import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeStatusWording, relayedWordingStage, statusMapAnswer } from '../../app.js';
import { seventeenTrackEvent } from '../../providers/seventeentrack/events.js';
import { event } from '../../providers/shared/result.js';
import { statusMap as universal } from '../../providers/status.js';
import type { CarrierEvent } from '../result/index.js';
import type { CarrierStatusMap } from '../status/statusMap.js';
import { classifyWording } from '../status/wording.js';
import { STATUS_MAPS } from './statusMaps.js';
import ceskaPosta from '../../carriers/ceska-posta/statuses.json' with { type: 'json' };

const carriers = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../carriers');
const answer = (carrier: string, providerCode: string | null, description: string) => statusMapAnswer({ carrier, providerCode, description });
const mapped = (stage: string) => ({ kind: 'mapped', stage });
const gap = { kind: 'intentional_gap', note: expect.any(String) };
const unknown = { kind: 'unknown' };

describe('status map answers', () => {
  it('normalizes wording as the app keys its observations', () => {
    expect(normalizeStatusWording('  Parcel\thanded   to DPD\n')).toBe('parcel handed to dpd');
    const long = `${'A'.repeat(499)} B C`;
    expect(normalizeStatusWording(long)).toBe(`${'a'.repeat(499)} `);
    // Stored wording can be asked again as it is.
    expect(normalizeStatusWording('parcel handed to dpd')).toBe('parcel handed to dpd');
  });

  it('reads a relayed wording by a carrier\'s map only where the map reads wording without a code whole', () => {
    expect(relayedWordingStage('spring-gds', 'Driver is en route')).toBe('out_for_delivery');
    expect(relayedWordingStage('spring-gds', 'Example wording')).toBeUndefined();
    expect(relayedWordingStage('pos-malaysia', 'Transfer in progress')).toBe('in_transit');
    // Royal Mail's map reads such wording by keywords: asked, it would read a redelivery request as an acceptance.
    expect(answer('royal-mail', null, 'Delivery request received')).toEqual(mapped('accepted'));
    expect(relayedWordingStage('royal-mail', 'Delivery request received')).toBeUndefined();
    expect(relayedWordingStage('unknown', 'Driver is en route')).toBeUndefined();
    expect(relayedWordingStage('example-carrier', 'Driver is en route')).toBeUndefined();
    // iMile's sentences, as Ship24 relays them without iMile's codes, its centre in 【】 or not.
    expect(['【iMile Example DC Center】Your order has been received.', 'Your order has been shipped from 【iMile Example DC Center】.',
      'Your order has assigned delivery drvier.', 'Your order has an unread wording.'].map((wording) => relayedWordingStage('imile', wording)))
      .toEqual(['in_transit', 'in_transit', 'in_transit', undefined]);
  });

  it("answers DPD's codes, and the codes and labels it leaves unmapped on purpose", () => {
    expect(answer('dpd', 'DLO', 'Your parcel is out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dpd', 'HUI', 'Your parcel arrived at our hub')).toEqual(mapped('in_transit'));
    expect(answer('dpd', 'DELIVERED', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('dpd', 'PARCEL_HANDED', 'Parcel handed to DPD')).toEqual({
      kind: 'intentional_gap',
      note: "DPD's map leaves it unmapped on purpose: it moves the parcel in transit without a milestone of its own.",
    });
    for (const code of ['IN_TRANSIT', 'AT_DELIVERY_CENTER', 'ORI', 'SPL', 'OTHER', 'SPE', 'MSDLO', 'MIDLI', 'MIA', 'MII', 'ENA']) {
      expect(answer('dpd', code, 'Any wording at all'), code).toEqual(gap);
    }
    // A label gap covers that wording without a code, and only then.
    expect(answer('dpd', null, '  Your parcel is ON its way')).toEqual({
      kind: 'intentional_gap', note: "The label of IN_TRANSIT, which DPD's map leaves unmapped on purpose.",
    });
    // The recipient's delivery instruction and its receipt keep the stage wherever they come without their codes.
    expect(answer('dpd', null, 'Your parcel will be delivered to a safe place according to your instructions')).toEqual({
      kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/),
    });
    expect(answer('dpd', null, 'We received your delivery instructions')).toEqual({
      kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/),
    });
    expect(answer('dpd', 'ZZZ', 'Your parcel is on its way')).toEqual(unknown);
    // A code gap covers no wording that came without the code.
    expect(answer('dpd', null, 'Your parcel arrived at our depot')).toEqual(unknown);
    expect(answer('dpd', null, 'Parcel out for delivery')).toEqual(unknown);
  });

  it("answers DPD Germany's app scans by their wording, and its guest API by DPD's codes", () => {
    expect(answer('dpd-de', null, 'Picked up from Pickup parcelshop by consignee.')).toEqual(mapped('delivered'));
    expect(answer('dpd-de', null, 'delivered by driver to dpd pickup parcelshop/ station.')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dpd-de', null, 'Pickup ordered for: 05.01.2026')).toEqual(mapped('registered'));
    expect(answer('dpd-de', null, 'Parcel handed to DPD')).toEqual(mapped('accepted'));
    // BRT's leg of a parcel DPD brings from Italy, in BRT's labels without a code, as DPD Germany's adapter relays it.
    expect(answer('dpd-de', null, 'SHIPPING INFO SENT TO BRT')).toEqual(mapped('registered'));
    expect(answer('dpd-de', null, 'FORWARD TO OTHER DEPOT')).toEqual(mapped('in_transit'));
    expect(answer('dpd-de', 'DLO', 'Your parcel is out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dpd-de', 'PARCEL_HANDED', 'Parcel handed to DPD')).toEqual(gap);
    expect(answer('dpd-de', 'DEX', "We couldn't deliver your parcel, it will soon be available at a retrieval point")).toEqual(mapped('failed_attempt'));
    expect(answer('dpd-de', 'DEHDY', 'Your parcel has been delivered to the retrieval point')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dpd-de', 'DODEYY', 'We received the proof of delivery')).toEqual(gap);
    // DPD Austria's scans on a parcel it delivers, by myDPD's names for their state; DPD's own codes keep their reading.
    expect(answer('dpd-de', 'IN_DEPOT', 'In parcel delivery center')).toEqual(mapped('in_transit'));
    expect(answer('dpd-de', 'ON_THE_WAY', 'Parcel on the way')).toEqual(mapped('in_transit'));
    expect(answer('dpd-de', 'IN_DELIVERY', 'In delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dpd-de', 'ORDER_DATA', 'Order data transmitted')).toEqual(mapped('registered'));
    expect(answer('dpd-de', 'HANDOVER/BOX', 'Handed over to a Pickup station')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dpd-de', 'RETURN_TO_SENDER', 'Return to sender')).toEqual(mapped('exception'));
    // The guest API's label for a status DPD leaves out, copied as an undated headline, stays out; the hand-over is
    // also the app's scan. The Swiss page's other labels are not read for German lookups.
    expect(answer('dpd-de', null, 'Your parcel is on its way')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('dpd-de', null, 'Parcel handed to DPD')).toEqual(mapped('accepted'));
    expect(answer('dpd-de', null, 'Picked up')).toEqual(unknown);
  });

  it('answers the other declared maps by their own keys', () => {
    expect(answer('gofo-fr', '205', 'Livré')).toEqual(mapped('delivered'));
    expect(answer('gofo-it', '205', 'Consegnato')).toEqual(mapped('delivered'));
    expect(answer('gofo-fr', '205', 'Consegnato')).toEqual(unknown);
    expect(answer('gofo-it', '205', 'Livré')).toEqual(unknown);
    expect(answer('gofo-fr', '206', "Échec de la livraison, motif : Le destinataire n'est pas chez lui")).toEqual(mapped('failed_attempt'));
    expect(answer('gofo-it', '206', 'Consegna fallita, tipo:Destinatario assente')).toEqual(mapped('failed_attempt'));
    expect(answer('gofo-it', '206', 'Consegna fallita, tipo: Indirizzo errato')).toEqual(mapped('failed_attempt'));
    expect(answer('gofo-fr', '206', 'Alerte')).toEqual(mapped('exception'));
    expect(answer('gofo-nl', '205', 'Bezorgd in de brievenbus')).toEqual(mapped('delivered'));
    expect(answer('gofo-nl', '205', 'Consegnato')).toEqual(unknown);
    expect(answer('gofo-nl', '206', 'Waarschuwing')).toEqual(mapped('exception'));
    expect(answer('gofo-es', '205', 'Entregado por En el buzón, PIN: No')).toEqual(mapped('delivered'));
    expect(answer('gofo-es', '205', 'Consegnato')).toEqual(unknown);
    expect(answer('gofo-es', '206', 'Entrega fallida')).toEqual(mapped('failed_attempt'));
    expect(answer('gofo-es', '206', 'Alerta')).toEqual(mapped('exception'));
    expect(answer('omgo', null, 'Completed Unloading at Delivery Location')).toEqual(mapped('in_transit'));
    expect(answer('omgo', null, 'Tendered for Delivery')).toEqual(mapped('in_transit'));
    expect(answer('tnt', 'RES', 'Shipment delivered in good condition')).toEqual(mapped('delivered'));
    expect(answer('tnt', null, 'Livré')).toEqual(mapped('delivered'));
    expect(answer('tnt', 'ZZ', 'Shipment delivered in good condition')).toEqual(unknown);
    expect(answer('postlogistics', 'DLV', 'Livré')).toEqual(mapped('delivered'));
    expect(answer('postlogistics', 'IMG', 'IMAGE')).toEqual(gap);
    expect(answer('postlogistics', null, 'Image')).toEqual(unknown);
    expect(answer('ups', 'OF', 'Out For Delivery Today')).toEqual(mapped('out_for_delivery'));
    expect(answer('ups', 'PC', 'RFID Confirmed Pickup')).toEqual(mapped('accepted'));
    // Directions to the address needed after the round: the delivery waits on them, as on a wrong name (AD).
    expect(answer('ups', 'A9', 'Directions to the address are required to complete delivery. We are attempting to update this information. / Your delivery will be rescheduled.'))
      .toEqual(mapped('exception'));
    expect(answer('gofo', '414', 'In Transit to Next Facility')).toEqual(mapped('in_transit'));
    expect(answer('gofo', '810', 'In Transit to Next Facility')).toEqual(mapped('in_transit'));
    expect(answer('gofo', '802', 'Pickup Exception, GOFO has not Received the Package from the Warehouse yet.')).toEqual(mapped('registered'));
    expect(answer('gofo', '205', 'Delivered, In Mailbox')).toEqual(mapped('delivered'));
    expect(answer('gofo', '205', 'Synthetic scan')).toEqual(unknown);
    expect(answer('gofo', '202', 'Arrived at GOFO Regional Origin Hub')).toEqual(mapped('accepted'));
    expect(answer('gofo', '202', 'Arrived at GOFO Regional Hub')).toEqual(mapped('in_transit'));
    expect(answer('aliexpress', 'GTMS_ORDER_INFO_UPDATE', 'Delivery details updated')).toEqual(gap);
    // Without a code, UPS's map reads only the rendered page's banner.
    expect(answer('ups', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('ups', null, 'Arrived at Facility')).toEqual(unknown);
    expect(answer('ups', 'XX', 'Delivered')).toEqual(unknown);
    expect(answer('yunexpress', null, 'Arrived at GOFO Regional Destination Facility')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'REMINDER EMAIL SENT FAILED')).toEqual(gap);
    expect(answer('yunexpress', null, 'Shipping Label Created')).toEqual(mapped('registered'));
    expect(answer('yunexpress', null, 'Shipment is in transit to carrier')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'Delivery failed, type: Recipient absent or delivery location inaccessible. We will attempt redelivery soon.'))
      .toEqual(mapped('failed_attempt'));
    expect(answer('yunexpress', null, 'The parcel is being stored in the GLS parcel center. It could not be delivered as the parcel box was occupied.'))
      .toEqual(mapped('failed_attempt'));
    // A card left after a transfer, stored with or without the courier page's markup around it.
    expect(answer('yunexpress', null, '1 item has been transferred to Example (synthville) CARD LEFT')).toEqual(mapped('failed_attempt'));
    expect(answer('yunexpress', null, "1 item has been transferred to Example (synthville) <b><a href='/Contact?tracNum=CP000000000001'>CARD LEFT</a></b>"))
      .toEqual(mapped('failed_attempt'));
    // Ecoscooting's last mile as the feed relays it: its acceptance is a hand-over, its missed round carries a reason.
    expect(answer('yunexpress', null, 'Your shipment has been accepted by delivery carrier')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'Your shipment has been processed at sorting center and ready for shipping')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'Your shipment is out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('yunexpress', null, 'Your shipment delivery attempt failed [Recipient address unknown/incorrect]')).toEqual(mapped('failed_attempt'));
    expect(answer('yunexpress', null, 'Your shipment delivery attempt failed')).toEqual(mapped('failed_attempt'));
    expect(answer('yunexpress', null, 'Your shipment delivery attempt failed [Example] and was returned')).toEqual(unknown);
    expect(answer('four-px', 'FPX_O_IR', 'Order information has been transmitted to DPD.')).toEqual(mapped('registered'));
    expect(answer('four-px', 'FPX_O_IR', 'Order information has been transmitted to Example Post.')).toEqual(mapped('registered'));
    expect(answer('four-px', 'FPX_O_IR', 'Label creation')).toEqual(mapped('registered'));
    expect(answer('four-px', 'FPX_O_IR', 'Manifest created')).toEqual(mapped('in_transit'));
    expect(answer('four-px', 'FPX_D_APC', 'Arrival at processing center')).toEqual(mapped('in_transit'));
    expect(answer('j-and-t-au', null, 'Your parcel is out for delivery. If you have any questions, please call, Thank you for your patience.')).toEqual(mapped('out_for_delivery'));
    expect(answer('j-and-t-au', null, 'Your parcel has been delivered.If you have any questions,please call. We look forward to serving you again.')).toEqual(mapped('delivered'));
    expect(answer('dhl-express', 'PL', 'Processed at EXAMPLE CITY - FRANCE')).toEqual(mapped('in_transit'));
    expect(answer('dhl-express', null, 'Synthetic checkpoint')).toEqual(unknown);
    expect(answer('dhl-express', 'IC', 'Synthetic checkpoint')).toEqual(mapped('customs'));
    expect(answer('speedx', '57104', 'Out for Delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('speedx', '50001', 'Shipping Label Created')).toEqual(mapped('registered'));
    // A code SpeedX's map does not list is staged by its event's category, which the code alone lacks.
    expect(answer('speedx', '57999', 'Synthetic scan')).toEqual(unknown);
    expect(answer('speedx', null, 'Delivered')).toEqual(unknown);
    expect(answer('j-and-t', '94', 'Package will be delivered')).toEqual(mapped('out_for_delivery'));
    expect(answer('j-and-t', '210', 'Pick-Up')).toEqual(mapped('accepted'));
    // Every router scan carries its code, which alone gives the stage.
    expect(answer('j-and-t', null, 'Delivered')).toEqual(unknown);
    expect(answer('j-and-t', '999', 'Delivered')).toEqual(unknown);
    // HuaHan's scan 17TRACK relays without its code, and JS Express's partners' steps after the import release.
    expect(answer('huahan', null, 'Data processed')).toEqual(mapped('in_transit'));
    expect(answer('huahan', 'ZZ', 'Data processed')).toEqual(unknown);
    // The destination carrier's scans under IA or without a code; its record of a redirection moves nothing.
    expect(answer('huahan', 'IA', 'In Transit, Shipment remained at sorting hub')).toEqual(mapped('in_transit'));
    expect(answer('huahan', null, 'Delivery planned in the route of the courier')).toEqual(mapped('in_transit'));
    // Evri's depot holding the parcel, without its apostrophes, until its round, whose window comes without a code.
    expect(answer('huahan', 'IA', 'Your parcel is at the delivery depot and well let you know when its out for delivery')).toEqual(mapped('in_transit'));
    expect(answer('huahan', 'IA', "Your parcel is at the delivery depot and we'll let you know when it's out for delivery.")).toEqual(mapped('in_transit'));
    expect(answer('huahan', null, 'Your local courier will deliver your parcel between 12:30 and 14:30 today')).toEqual(mapped('out_for_delivery'));
    expect(answer('huahan', null, 'We will pick up your parcel from the sender soon.')).toEqual(mapped('registered'));
    expect(answer('huahan', null, 'The courier will deliver the parcel soon. Additional details are available in the SAMEDAY app, email or SMS.'))
      .toEqual(mapped('out_for_delivery'));
    expect(answer('huahan', null, 'The parcel was redirected. As soon as it is in the couriers possession, it will be processed as requested.')).toEqual(gap);
    expect(answer('huahan', 'ZZ', 'In Transit')).toEqual(unknown);
    // USPS's steps after JS Express hands the parcel over; USPS's record of the label moves nothing.
    expect(answer('js-express', null, 'Accepted at USPS Origin Facility')).toEqual(mapped('in_transit'));
    expect(answer('js-express', null, 'Arrived at Post Office')).toEqual(mapped('in_transit'));
    expect(answer('js-express', null, 'Shipping Label Created, USPS Awaiting Item')).toEqual(gap);
    expect(answer('dhlink', null, 'Departed Destination Hub')).toEqual(mapped('in_transit'));
    expect(answer('sfc', null, 'Delivery notice')).toEqual(gap);
    expect(answer('js-express', null, 'Prepared for last mile handover')).toEqual(mapped('in_transit'));
    expect(answer('js-express', null, 'The cargo tally in the supervised warehouse is in progress.')).toEqual(mapped('in_transit'));
    expect(answer('js-express', null, 'Domestic allocation has begun')).toEqual(mapped('in_transit'));
    expect(answer('js-express', null, 'Under domestic allocation')).toEqual(mapped('in_transit'));
    expect(answer('js-express', null, 'Inbound to customs temporary warehouse')).toEqual(mapped('customs'));
    expect(answer('imile', '1003', '【Sample DS】Shipment out for delivery.')).toEqual(mapped('out_for_delivery'));
    expect(answer('imile', null, 'The pick-up task has been cancelled.')).toEqual(gap);
    // BYHD's kind codes group wordings; the wording decides.
    expect(answer('byhd', 'ARRIVAL', '到达收货点')).toEqual(mapped('accepted'));
    expect(answer('byhd', 'SHIPMENT', 'Goods leaving the operation center')).toEqual(mapped('in_transit'));
    expect(answer('byhd', 'ARRIVAL', 'Synthetic arrival')).toEqual(unknown);
    // A courier's record of the parcel's data moves nothing.
    expect(answer('js-express', null, 'Your package is being prepared by the sender and will be handed over to us soon')).toEqual(gap);
    // China Post's domestic scans as JS Express and the providers relay them, any office in 【】.
    for (const carrier of ['js-express', 'unknown']) {
      for (const wording of ['邮件到达【示例市国际互换局】', '邮件离开【示例揽投部】，正在发往【示例市】', '邮件已在【示例揽投部】完成分拣，准备发出',
        '【示例市国际互换局】已出口直封', '已交承运商运输', '揽投配发', '航空公司接收', '航空公司启运', '承运商接收', '抵达', '出口海关/放行']) {
        expect(answer(carrier, null, wording), `${carrier} ${wording}`).toEqual(mapped('in_transit'));
      }
      expect(answer(carrier, null, '送交出口海关')).toEqual(mapped('customs'));
      expect(answer(carrier, null, '邮件已在【示例揽投部】完成分拣')).toEqual(unknown);
    }
  });

  it("answers 4PX's US label, JRT's order data and UniUni hand-over, JS Express's redelivery reminder, Meso Global's warehouse hand-over, SXW Express's export clearance and flight, and YunExpress's partner hub", () => {
    expect(answer('four-px', 'FPX_O_IRI', 'Label created')).toEqual(mapped('registered'));
    expect(answer('jrt', null, 'Parcel data received')).toEqual(mapped('registered'));
    // iMile's order record, relayed while JRT still has the parcel at origin.
    expect(answer('jrt', null, 'Order Creation, Order submitted, pending to receive.')).toEqual(mapped('registered'));
    expect(answer('jrt', null, 'Shipping information received. Your parcel is on its way to UniUni for delivery to you')).toEqual(mapped('in_transit'));
    // USPS's redelivery reminder is a notice that keeps the stage of the scan before it.
    expect(answer('js-express', 'OIT', 'Reminder to Schedule Redelivery of your item')).toEqual(gap);
    expect(answer('meso-global', null, 'DHL已交仓 UPS未交仓')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Clearence processing completed - Export')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'International flight has departed')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, "Arrived at Carrier's Regional Hub")).toEqual(mapped('in_transit'));
  });

  it("answers Blue Dart's network delay, DayOne's origin airport, PostNL's busy notice at Spring GDS, Yanwen's order data, La Poste's pickup point at Shouwu and 360Lion's distribution centre", () => {
    expect(answer('blue-dart', null, 'Network Delay, Will Impact Timely Delivery')).toEqual(mapped('in_transit'));
    expect(answer('dayone', null, 'Arrived at the origin international airport')).toEqual(mapped('in_transit'));
    expect(answer('spring-gds', 'G03', 'It’s very busy. Please allow for slightly slower delivery times. We’ll deliver your parcel as soon as we can.')).toEqual(mapped('in_transit'));
    expect(answer('yanwen', null, "Order information received. We're expecting your parcel to arrive with us.")).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('shouwu', null, 'FR, Votre envoi est disponible en point de retrait. Il y sera conservé pendant 15 jours calendaires et sera remis au destinataire sur présentation dune pièce didentité originale.,到达待取'))
      .toEqual(mapped('ready_for_pickup'));
    // La Poste's sort into the round (MD1) and its round put off (PB1), as Shouwu relays them, read as La Poste's map reads them.
    expect(answer('shouwu', null, 'FR, Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.,null')).toEqual(mapped('out_for_delivery'));
    expect(answer('shouwu', null, 'FR, Votre envoi na pas pu être distribué ce jour en raison dune situation indépendante de notre volonté. Il sera remis en distribution au plus tôt.,null'))
      .toEqual(mapped('in_transit'));
    expect(answer('360lion', 'WSD022', 'INGRESO A CEDI')).toEqual(mapped('in_transit'));
  });

  it("answers SkyPostal's hub check and transit station, Shouwu's carrier transit and DTDC's scheduled round", () => {
    expect(answer('skypostal', 'SHV', 'SHIPMENT VERIFIED')).toEqual(mapped('in_transit'));
    expect(answer('skypostal', 'PRS', 'PACKAGE RECEIVED AT TRANSIT STATION')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'In transit by carrier')).toEqual(mapped('in_transit'));
    expect(answer('dtdc', null, 'Scheduled for delivery')).toEqual(mapped('in_transit'));
  });

  it("answers UPS's delivery planning and TNT's delay, and leaves UPS's clearance and hold codes to the wording", () => {
    expect(answer('ups', 'I8', "Your package is in transit. We're updating plans to schedule your delivery.")).toEqual(mapped('in_transit'));
    expect(answer('ups', 'I8', 'The package will be forwarded to a UPS facility in the destination city.')).toEqual(mapped('in_transit'));
    expect(answer('tnt', 'MLH', "There's been a delay but we're working hard to deliver on time")).toEqual(mapped('in_transit'));
    // DB and EU each carry a step toward clearance and a hold resolved.
    for (const code of ['DB', 'EU']) expect(answer('ups', code, 'A hold on your package has been resolved.')).toEqual(gap);
    expect(answer('ups', 'DB', 'UPS is preparing your package for clearance. We will notify you if additional information is needed.')).toEqual(gap);
  });

  it("answers GEODIS Poland's partner abroad, SXW's partner hubs, Hermes's note at WanbExpress and DPD France's Pickup reminder", () => {
    expect(answer('geodis-pl', '52', 'International partner scheduled / issued for delivery')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Arrived at Origin Hub')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Departed Destination Hub')).toEqual(mapped('in_transit'));
    expect(answer('wanbexpress', null, 'Die Sendung wird an Hermes weitergeleitet. Weitere Informationen folgen, sobald uns die Sendung erreicht hat.'))
      .toEqual(mapped('in_transit'));
    expect(answer('wanbexpress', 'LastMileWarehouseDeparture', 'Departed from depot')).toEqual(mapped('in_transit'));
    for (const channel of ['SMS', 'e-mail']) {
      expect(answer('dpd-fr', null, `Le destinataire est relancé par ${channel} quant à la disponibilité de son colis dans le relais Pickup`))
        .toEqual(mapped('ready_for_pickup'));
    }
  });

  it("answers Poste Italiane's customs hold for papers, SEUR's LM999 delivery and QLGJ's import customs", () => {
    expect(answer('poste-italiane', null, 'Da verifiche presso il Centro di Lavorazione Internazionale la documentazione per lo svincolo risulta incompleta. '
      + 'Sarà contattato il destinatario')).toEqual(mapped('customs'));
    expect(answer('seur', 'LM999', 'EL ENVÍO ESTÁ ENTREGADO.')).toEqual(mapped('delivered'));
    expect(answer('qlgj', null, 'Arrived at customs clearance warehouse')).toEqual(mapped('customs'));
    expect(answer('qlgj', null, 'Customs clearance completed')).toEqual(mapped('in_transit'));
  });

  it("answers Speedaf's tax-day notice as a gap and the Belarus region on JRT's road line", () => {
    expect(answer('speedaf', '90', 'Parcel on the way')).toMatchObject({ kind: 'intentional_gap' });
    // The overland route's formalities: the export's at the border are a step on the way, the import's are customs until they end.
    expect(answer('speedaf', '241', 'Export formalities in process')).toEqual(mapped('in_transit'));
    expect(answer('speedaf', '253', 'Import formalities started')).toEqual(mapped('customs'));
    expect(answer('speedaf', '254', 'Import formalities completed')).toEqual(mapped('in_transit'));
    expect(answer('jrt', null, '白俄罗斯维捷布斯克州')).toEqual(mapped('in_transit'));
  });

  it("answers Allegro One's locker redirection, Delnext's collection points and the Latvian border queue on JRT's road line", () => {
    for (const wording of ['Przesyłka została przekierowana do maszyny', 'Wyznaczono punkt alternatywny', 'Alternative point has been indicated']) {
      expect(answer('allegro-one', null, wording.toLowerCase())).toEqual(mapped('in_transit'));
    }
    expect(answer('allegro-one', null, 'wygenerowano nowy kod odbioru')).toEqual(mapped('ready_for_pickup'));
    expect(answer('allegro-one', null, 'przesyłka nie została doręczona i wróciła do oddziału')).toEqual(mapped('failed_attempt'));
    expect(answer('delnext', null, 'Posicionado numa Parcel Shop')).toEqual(mapped('ready_for_pickup'));
    expect(answer('delnext', null, 'A encomenda foi entregue num Ponto de Recolha e aguarda que o destinatário proceda ao seu levantamento '
      + 'Consultar local do Ponto de Recolha')).toEqual(mapped('ready_for_pickup'));
    expect(answer('jrt', null, '拉脱维亚边境排队中，车辆较多拥堵')).toEqual(mapped('in_transit'));
    expect(answer('cne', '2', 'Terminal Notification of Arrival')).toEqual(mapped('in_transit'));
    expect(answer('cne', '80', 'Delivery to last mile operator')).toEqual(mapped('in_transit'));
    expect(answer('precision-deliveries', 'LINEHAUL_OUT', 'Your Shipment is on its way !')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Registered parcel data, parcel not dispatched yet')).toEqual(mapped('registered'));
    expect(answer('ups', 'ZT', 'Package processed')).toEqual(mapped('in_transit'));
    expect(answer('ups', 'ZU', 'Departed UPS Facility')).toEqual(mapped('in_transit'));
    expect(answer('whatsship', '31', '[ Synthetic Operation Center, , ] Express Delivery Arrived at the Site and Is on Truck Unloading.'))
      .toEqual(mapped('in_transit'));
  });

  it("answers Shouwu's line in China and abroad, HUA Express's flights, WanbExpress's partner data, Quick Fort's sorting warehouse, Sunyou's pickup point, Danniao's delivery station and Chit Chats' partner scans", () => {
    expect(answer('shouwu', null, 'Shipment Arrived At Distribution Center')).toEqual(mapped('accepted'));
    expect(answer('shouwu', null, 'Start Site Transport Shipment')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'The package is being submitted for customs clearance')).toEqual(mapped('customs'));
    expect(answer('shouwu', null, 'Linehaul Transit Parcel has entered the Linehaul network.')).toEqual(mapped('in_transit'));
    expect(answer('hua-express', null, 'Leaving the airport')).toEqual(mapped('in_transit'));
    expect(answer('hua-express', null, 'Arriving at the destination airport')).toEqual(mapped('in_transit'));
    expect(answer('wanbexpress', null, 'Shipment Data Uploaded')).toEqual(mapped('registered'));
    expect(answer('wanbexpress', null, 'Processed')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('wanbexpress', null, 'Shipment processed')).toEqual(mapped('in_transit'));
    expect(answer('quick-fort', null, 'Arrived at [GB] warehouse, Sorting in progress')).toEqual(mapped('in_transit'));
    expect(answer('sunyou', 'ReadyForPickup', 'Ready For Pickup')).toEqual(mapped('ready_for_pickup'));
    // Danniao's map lives in its parser and is registered all the same.
    expect(answer('danniao', 'TMS_SITE_IN', '您的包裹已到达【站】')).toEqual(mapped('in_transit'));
    expect(answer('danniao', 'CREATE', '商品已经下单')).toEqual(mapped('registered'));
    // A sort hub's receipt the day after Chit Chats' own is no new acceptance.
    expect(answer('chit-chats', 'in_transit', 'Received at sort hub')).toEqual(mapped('in_transit'));
    expect(answer('chit-chats', 'in_transit', 'Arrived at Sorting Facility')).toEqual(mapped('in_transit'));
    expect(answer('chit-chats', 'pre_transit', 'Label Created')).toEqual(mapped('registered'));
  });

  it("answers MailAmericas' branch return after a round as a failed round, ZTO's stopped delivery, FAN Courier's oversized FANbox parcel and Danniao's delivery round", () => {
    expect(answer('mailamericas', 'DV-1', 'Devolución en sucursal')).toEqual(mapped('failed_attempt'));
    expect(answer('zto', 'TERMINATED', '配送终止')).toEqual(mapped('exception'));
    expect(answer('fan-courier', 'S55', 'Box size exceeded')).toEqual(mapped('in_transit'));
    expect(answer('danniao', 'TMS_DELIVERING', '快递员正在为您派送')).toEqual(mapped('out_for_delivery'));
  });

  it("reads Ukrposhta's Ukrainian wording as providers relay it without a code", () => {
    for (const carrier of ['ukrposhta', 'unknown']) {
      expect(answer(carrier, null, 'Прийнято')).toEqual(mapped('accepted'));
      expect(answer(carrier, null, 'Відправлення прийняте')).toEqual(mapped('accepted'));
      for (const wording of ['Прибуло до логістичного центру', 'Виїхало з логістичного центру', 'Виїхало з відділення', 'Прибуло до Сортувального депо',
        'Прибуло до міжнародного терміналу', 'Випущено з митного контролю для подальшої доставки',
        'Оброблено на міжнародному терміналі та прямує до країни призначення']) {
        expect(answer(carrier, null, wording), `${carrier} ${wording}`).toEqual(mapped('in_transit'));
      }
      expect(answer(carrier, null, 'Підготовлено для проведення митного контролю')).toEqual(mapped('customs'));
      expect(answer(carrier, null, 'Прибуло до відділення зразка')).toEqual(unknown);
    }
  });

  it("answers La Poste by the group and code it reads, for every carrier its adapter serves", () => {
    const sort = 'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.';
    expect(answer('la-poste', 'DISTOU/MD1', sort)).toEqual(mapped('out_for_delivery'));
    expect(answer('delivengo', 'DISTOU/MD1', sort)).toEqual(mapped('out_for_delivery'));
    expect(answer('la-poste', 'AG1', 'Votre colis vous attend')).toEqual(mapped('ready_for_pickup'));
    expect(answer('la-poste', 'DISARR', 'Votre colis est en cours d’acheminement')).toEqual(mapped('in_transit'));
    // An import's crossing, under groups the map does not read.
    expect(answer('la-poste', 'ACHORI/ET2', 'Votre envoi est prêt à partir de son territoire d’expédition.')).toEqual(mapped('in_transit'));
    expect(answer('la-poste', 'DISINTAS/ET3', 'Votre envoi poursuit son acheminement sur son territoire de destination.')).toEqual(mapped('in_transit'));
    // Under keys the map does not read, the stage comes from wording and a default.
    expect(answer('la-poste', null, 'Votre colis vous attend dans votre point de retrait')).toEqual(unknown);
    expect(answer('la-poste', 'XYZ/ZZ9', sort)).toEqual(unknown);
  });

  it('keeps Chronopost codes to the wording seen with them, and its notice is a gap', () => {
    expect(answer('chronopost', 'DC', "Colis en cours de préparation chez l'expéditeur")).toEqual(mapped('registered'));
    expect(answer('chronopost', 'DC', 'Colis livré')).toEqual(unknown);
    expect(answer('chronopost', 'TA', 'Colis en cours de livraison')).toEqual(mapped('out_for_delivery'));
    expect(answer('chronopost', 'RB', 'Colis en cours de livraison au point de retrait')).toEqual(mapped('in_transit'));
    expect(answer('chronopost', 'AN', "Remise du colis annulée par l'expéditeur")).toEqual(mapped('exception'));
    expect(answer('chronopost', 'AB', 'Colis mis à disposition au point de retrait')).toEqual(mapped('ready_for_pickup'));
    expect(answer('chronopost', 'TA', 'Colis en cours de livraison par le livreur')).toEqual(mapped('out_for_delivery'));
    expect(answer('chronopost', 'TA', 'Livraison effectuée')).toEqual(unknown);
    expect(answer('chronopost', 'SM', 'Destinataire informé par SMS ou mail')).toEqual(gap);
    expect(answer('chronopost', 'CL', 'Instruction de livraison reçue')).toEqual(gap);
    expect(answer('chronopost', 'I', 'Colis en attente')).toEqual(gap);
    expect(answer('chronopost', 'I', 'Colis en attente de dédouanement')).toEqual(unknown);
    expect(answer('chronopost', 'SM', 'Autre message')).toEqual(unknown);
    // A partner's missed round under N, as its postponement is.
    expect(answer('chronopost', 'N', 'Colis non livré : client absent')).toEqual(mapped('failed_attempt'));
    expect(answer('chronopost', 'N', 'Livraison reportée')).toEqual(mapped('in_transit'));
    expect(answer('chronopost', 'P', 'Colis non livré')).toEqual(unknown);
  });

  it('reads the last segment of a Swiss Post code, and a revoked scan has no stage', () => {
    expect(answer('swiss-post', 'PARCEL.*.1.2101', 'Ready for pick-up at PickPost / My Post 24 point')).toEqual(mapped('ready_for_pickup'));
    // A sender's data moves nothing: it keeps the stage of the scan before it.
    expect(answer('swiss-post', 'LETTER.*.106.859', 'Your shipment will shortly be handed over to the Swiss Post')).toEqual(gap);
    expect(answer('swiss-post', 'LETTER.*.89.620', 'Consignment recorded by the foreign sender (data delivered)')).toEqual(gap);
    expect(answer('swiss-post', 'LETTER.*.93.9112', 'Enquiry initiated')).toEqual(gap);
    expect(answer('swiss-post', 'PARCEL.*.1.4000', 'Delivered — Revocation')).toEqual(unknown);
    // The tracker's other languages: the code still decides, and a revoked scan has no stage in any of them.
    expect(answer('swiss-post', 'PARCEL.*.1.4000', 'Distribué')).toEqual(mapped('delivered'));
    for (const revoked of ['Distribué — Révocation', 'Zugestellt — Widerruf', 'Recapitato — Revoca']) {
      expect(answer('swiss-post', 'PARCEL.*.1.4000', revoked)).toEqual(unknown);
    }
    expect(answer('swiss-post', 'PARCEL.*.1.9224', 'Order triggered by recipient: forward')).toEqual(gap);
    expect(answer('swiss-post', 'LETTER.*.90.1800', 'Delay')).toEqual(gap);
    expect(answer('swiss-post', 'PARCEL.*.0.501', 'Picked up at the client')).toEqual(mapped('accepted'));
    expect(answer('swiss-post', 'PARCEL.*.1.502', 'Picked up')).toEqual(mapped('accepted'));
    expect(answer('swiss-post', 'PARCEL.*.1.2000', 'Delivered over counter')).toEqual(mapped('delivered'));
    expect(answer('swiss-post', 'PARCEL.*.1.9999', 'Synthetic scan')).toEqual(unknown);
    expect(answer('swiss-post', 'PARCEL.*.6144.4100', 'Delivery failed')).toEqual(mapped('failed_attempt'));
    expect(answer('swiss-post', 'PARCEL.*.6144.1400', 'Arrival in special delivery')).toEqual(mapped('in_transit'));
    expect(answer('swiss-post', 'PARCEL.*.6144.1300', 'Sorting - forwarding')).toEqual(mapped('in_transit'));
    expect(answer('swiss-post', 'PARCEL.*.1.9400', 'Consignment poste restante in post office and ready for collection')).toEqual(mapped('ready_for_pickup'));
  });

  it("answers SFC's origin clearance and Allegro One's refusal at the door by their wording", () => {
    expect(answer('sfc', null, 'shipment started the customs clearance process at origin')).toEqual(mapped('in_transit'));
    expect(answer('allegro-one', null, 'recipient has refused to accept')).toEqual(mapped('failed_attempt'));
  });

  it("answers Helthjem's night booking and missed night round by their event codes, not their delivering state, and a missed delivery by its wording", () => {
    expect(answer('helthjem', 'DELIVERING/057', 'Budet fikk ikke med seg pakken din ut i natt.')).toEqual(mapped('in_transit'));
    expect(answer('helthjem', 'DELIVERING/057', 'Budet fant dessverre ikke et trygt sted å levere pakken.')).toEqual(mapped('failed_attempt'));
    expect(answer('helthjem', 'DELIVERING/113', 'Planlagt levering natt til 24. oktober!')).toEqual(mapped('in_transit'));
  });

  it("answers DPD Germany's full pickup point, its line haul and its failed notice by their codes", () => {
    expect(answer('dpd-de', 'DEXD', 'There was an issue to drop off your parcel due to a lack of space in the retrieval point')).toEqual(mapped('failed_attempt'));
    expect(answer('dpd-de', 'LHI', 'Your parcel is on its way')).toEqual(mapped('in_transit'));
    expect(answer('dpd-de', 'LHS', 'Your parcel is on its way')).toEqual(mapped('in_transit'));
    expect(answer('dpd-de', 'MSDLX', "We couldn't send a notification with your delivery details")).toEqual(gap);
    expect(answer('seur', 'LT859', 'EL ENVÍO ESTÁ EN TRÁNSITO INTERNACIONAL. PRÓXIMAMENTE LLEGARÁ A LAS INSTALACIONES DE DESTINO.')).toEqual(mapped('in_transit'));
  });

  it("answers Pošta Slovenije's departure from its outward office of exchange by its UPU code", () => {
    expect(answer('posta-slovenije', 'EMC', 'Departure from outward OE')).toEqual(mapped('in_transit'));
  });

  it("answers MailAmericas by its codes, and leaves its tax ID checks and the buyer's form out on purpose", () => {
    expect(answer('mailamericas', 'LM-2', 'Delivery office: In distribution')).toEqual(mapped('out_for_delivery'));
    for (const code of ['SM-1', 'SM-2', 'SM-4', 'SM-9']) expect(answer('mailamericas', code, 'Synthetic notice'), code).toEqual(gap);
    expect(answer('mailamericas', null, 'Buyer info: Form Received')).toEqual(unknown);
  });

  it("answers bpost by its English wording, a locker placeholder the parser fills included", () => {
    expect(answer('bpost', null, 'Item available at the bbox locker')).toEqual(mapped('ready_for_pickup'));
    expect(answer('bpost', null, "item on it's way to {{bboxrebrand}}")).toEqual(mapped('in_transit'));
    expect(answer('bpost', null, 'item available at the {{bboxrebrand}}')).toEqual(mapped('ready_for_pickup'));
    expect(answer('bpost', null, 'Item delivered')).toEqual(mapped('delivered'));
    expect(answer('bpost', null, 'drop off item by the customer')).toEqual(mapped('accepted'));
    expect(answer('bpost', null, 'item accepted after deposit by sender')).toEqual(mapped('accepted'));
    expect(answer('bpost', null, 'Synthetic scan')).toEqual(unknown);
    expect(answer('bpost', 'ZZ', 'Item delivered')).toEqual(unknown);
  });

  it("answers Poste Italiane's wording, its failed round with the next day before the round it announces", () => {
    expect(answer('poste-italiane', null, 'non è stato possibile effettuare la consegna. la spedizione sarà in consegna il primo giorno lavorativo utile a partire dal 2026-01-01 00:00'))
      .toEqual(mapped('failed_attempt'));
    expect(answer('poste-italiane', null, 'la spedizione è in consegna')).toEqual(mapped('out_for_delivery'));
    expect(answer('poste-italiane', null, 'la spedizione è stata consegnata')).toEqual(mapped('delivered'));
    expect(answer('poste-italiane', null, 'cambio disposizioni di consegna')).toEqual(gap);
    expect(answer('poste-italiane', null, "la spedizione è stata presa in carico da un nostro operatore presso l'ufficio postale")).toEqual(mapped('accepted'));
    expect(answer('poste-italiane', null, 'la spedizione è stata presa in carico da un nostro operatore presso il domicilio del mittente')).toEqual(mapped('accepted'));
    expect(answer('poste-italiane', null, 'da un nostro operatore presso l’ufficio postale')).toEqual(mapped('accepted'));
    expect(answer('poste-italiane', null, 'la spedizione è stata presa in carico')).toEqual(mapped('registered'));
    expect(answer('poste-italiane', null, 'a seguito di acquisto da poste.it')).toEqual(mapped('registered'));
    // Registered mail's movements under the label the official page gives their box.
    expect(answer('poste-italiane', null, "Presa in carico da un nostro operatore presso l'Ufficio Postale")).toEqual(mapped('accepted'));
    expect(answer('poste-italiane', null, 'Presa in carico a seguito di acquisto da poste.it')).toEqual(mapped('registered'));
    expect(answer('poste-italiane', null, 'In transito')).toEqual(mapped('in_transit'));
    expect(answer('poste-italiane', null, 'In transito presso il paese estero')).toEqual(mapped('in_transit'));
    expect(answer('poste-italiane', null, 'In consegna')).toEqual(mapped('out_for_delivery'));
    expect(answer('poste-italiane', null, 'Consegnata con successo')).toEqual(mapped('delivered'));
    expect(answer('poste-italiane', null, 'Presa in carico')).toEqual(unknown);
  });

  it("answers Cainiao's action codes, and the wording the queue holds without one", () => {
    expect(answer('aliexpress', 'TD_TRANS_ARRIVE_DCP', 'Awaiting for transit to final delivery office')).toEqual(mapped('in_transit'));
    expect(answer('aliexpress', 'GTMS_SIGNED', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('aliexpress', 'GWMS_ACCEPT', 'Shipment accepted by the warehouse')).toEqual(mapped('registered'));
    expect(answer('aliexpress', 'GTMS_DEL_FAILURE', 'Delivery attempt failed')).toEqual(mapped('failed_attempt'));
    expect(answer('aliexpress', 'GTMS_STA_SIGN_FAILURE', 'Synthetic failure')).toEqual(mapped('exception'));
    for (const wording of ['Arrived at linehaul office', 'Handed over from linehaul office', 'Leaving transit country/region',
      'Awaiting for transit to final delivery office', '[Exampleville] Departed from destination country/region sorting center']) {
      expect(answer('aliexpress', null, wording), wording).toEqual(mapped('in_transit'));
    }
    expect(answer('aliexpress', 'GTMS_DO_DEPART', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    // Cainiao Express's steps before it has a partner's parcel.
    expect(answer('aliexpress', 'LABEL_CREATED', 'Shipment data information received')).toEqual(mapped('registered'));
    expect(answer('aliexpress', 'PARTNER_OUTBOUND_FR', "Shipment has left Cainiao Express's partner facility")).toEqual(mapped('in_transit'));
    expect(answer('aliexpress', 'IN_TRANSIT_FR', 'Shipment is in transit to Cainiao Express')).toEqual(mapped('in_transit'));
    // Russian Post's operations, relayed in its words under a code of their own.
    for (const [wording, stage] of [['[CN 101000] Прием', 'in_transit'], ['Обработка,Прибыло в место международного обмена', 'in_transit'],
      ['Таможенное декларирование,Данные от торговой площадки получены', 'registered'], ['Таможенное оформление', 'customs'],
      ['Таможенное оформление,Выпущено таможней', 'in_transit'], ['Обработка,Прибыло в место вручения', 'ready_for_pickup'],
      ['Неудачная попытка вручения,Временное отсутствие адресата', 'failed_attempt'], ['Вручение,Вручение адресату', 'delivered'],
      ['Вручение,Отправителю курьером', 'returned'], ['Возврат,Отказ адресата', 'exception']] as const) {
      expect(answer('aliexpress', 'VISIBLE_UNKOWN', wording), wording).toEqual(mapped(stage));
    }
    expect(answer('aliexpress', 'VISIBLE_UNKOWN', 'Обработка,Направлено извещение')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('aliexpress', 'VISIBLE_UNKOWN', 'Synthetic scan')).toEqual(unknown);
    expect(answer('aliexpress', 'NEW_UNSEEN_CODE', 'Synthetic scan')).toEqual(unknown);
    expect(answer('aliexpress', null, 'Carrier update')).toEqual(unknown);
  });

  it("answers the Cainiao scans in front of an iMile history by Cainiao's map, and iMile's own by iMile's", () => {
    expect(answer('imile', 'PU_PICKUP_SUCCESS', 'Received by logistics company')).toEqual(mapped('accepted'));
    expect(answer('imile', 'CC_EX_START', 'Export customs clearance started')).toEqual(mapped('in_transit'));
    expect(answer('imile', 'CC_IM_START', 'Import customs clearance started')).toEqual(mapped('customs'));
    expect(answer('imile', 'LH_DEPART', 'Departed from departure country/region')).toEqual(mapped('in_transit'));
    expect(answer('imile', 'GTMS_ORDER_INFO_UPDATE', 'Delivery details updated')).toEqual(gap);
    expect(answer('imile', 'NEW_UNSEEN_CODE', 'Synthetic scan')).toEqual(unknown);
    // A numeric code is iMile's own, whatever Cainiao's map would say of its wording.
    expect(answer('imile', '1003', 'User not at home')).toEqual(mapped('failed_attempt'));
    expect(answer('imile', '1003', 'Refuse to accept')).toEqual(mapped('failed_attempt'));
    expect(answer('imile', '1003', 'Rejected by Consignee')).toEqual(mapped('failed_attempt'));
    expect(answer('yunexpress', null, '<Rejected by Consignee>')).toEqual(mapped('failed_attempt'));
    expect(answer('imile', '1003', 'Traffic, Strike, Bad weather')).toEqual(mapped('failed_attempt'));
    expect(answer('dhlink', null, 'Package received and scanned at warehouse')).toEqual(mapped('accepted'));
    expect(answer('globalpost', null, 'Departed from Origin Country')).toEqual(mapped('in_transit'));
    expect(answer('globalpost', null, 'Delayed, No Action Required')).toEqual(mapped('in_transit'));
    expect(answer('globalpost', null, 'Arrived in Destination Country Tracking updates may take time— rest assured, your package is still on its way.')).toEqual(mapped('in_transit'));
    expect(answer('globalpost', null, 'Arrived in Destination Country, Example note')).toEqual(unknown);
    expect(answer('mayiyinfu', null, 'The shipment has been loaded onto the delivery vehicle')).toEqual(mapped('out_for_delivery'));
    expect(answer('mayiyinfu', null, 'The shipment has been successfully delivered')).toEqual(mapped('delivered'));
    expect(answer('imile', '9999', 'Departed from departure country/region')).toEqual(unknown);
  });

  it("answers DPD France's wording, the only key its trace page has", () => {
    expect(answer('dpd-fr', null, 'Votre colis a été pris en charge dans notre réseau')).toEqual(mapped('accepted'));
    expect(answer('dpd-fr', null, 'Le destinataire est informé par SMS de la prise en charge de son colis dans notre réseau'))
      .toEqual(gap);
    expect(answer('dpd-fr', null, 'Le destinataire est informé par e-mail de la livraison de son colis ce jour'))
      .toEqual(mapped('out_for_delivery'));
    expect(answer('dpd-fr', null, 'Synthetic wording')).toEqual(unknown);
    expect(answer('dpd-fr', 'DLO', 'Votre colis est livré')).toEqual(unknown);
  });

  it("answers Correos by its event code, and its office hold without one", () => {
    expect(answer('correos-spain', 'B030000V', 'En oficina de cambio')).toEqual(mapped('in_transit'));
    expect(answer('correos-spain', 'D050000V', 'Llegada a oficina de cambio')).toEqual(mapped('in_transit'));
    expect(answer('correos-spain', 'G01L020V', 'A disposición del destinatario')).toEqual(mapped('ready_for_pickup'));
    expect(answer('correos-spain', null, 'A disposición del destinatario')).toEqual(mapped('ready_for_pickup'));
    expect(answer('correos-spain', 'A010000V', 'Admitido.')).toEqual(mapped('accepted'));
    expect(answer('correos-spain', 'A010AA0V', 'Accepted')).toEqual(mapped('accepted'));
    // Origin customs holds the parcel; a completed customs processing puts it back in transit.
    expect(answer('correos-spain', 'B170000V', 'En aduana de origen')).toEqual(mapped('customs'));
    expect(answer('correos-spain', 'E510000V', 'Finalizada tramitación aduanera')).toEqual(mapped('in_transit'));
    // An import under customs transit stays in customs until its procedures finish.
    expect(answer('correos-spain', 'E508700V', 'Transit authorised')).toEqual(mapped('customs'));
    expect(answer('correos-spain', 'E190000V', 'Customs procedures finished')).toEqual(mapped('in_transit'));
    expect(answer('correos-spain', 'Z999999Z', 'A disposición del destinatario')).toEqual(unknown);
    expect(answer('correos-spain', null, 'Admitido.')).toEqual(unknown);
  });

  it("reads Correos's customs record of an item not yet in Spain, as providers relay it, as information only", () => {
    expect(answer('unknown', null, 'Shipment information has been received from the postal operator at the point of origin although the shipment has not yet arrived in Spain.'))
      .toEqual(mapped('registered'));
    expect(answer('unknown', null, 'Generado envío aduanero. Se ha recibido la información del envío por parte del operador postal de origen, aunque el envío todavía no ha tenido llegada a España'))
      .toEqual(mapped('registered'));
    expect(answer('unknown', 'InfoReceived', 'PRE-ADMISIÓN, Generado envío aduanero, Se ha recibido la información del envío por parte del operador postal de origen, aunque el envío todavía no ha tenido llegada a España'))
      .toEqual(mapped('registered'));
    // An arrival only negated elsewhere is still read by the broad rules.
    expect(answer('unknown', null, 'Arrived in Spain')).toEqual(mapped('in_transit'));
  });

  it("answers USPS's missed rounds as an aggregator relays them with the scan's place", () => {
    expect(answer('unknown', null, 'No Such Number, SAMPLE CITY, CA 90000')).toEqual(mapped('failed_attempt'));
    expect(answer('unknown', null, 'Redelivery Scheduled for Next Business Day, SAMPLE CITY, CA 90000')).toEqual(mapped('failed_attempt'));
    expect(answer('unknown', null, 'No Such Number')).toEqual(mapped('failed_attempt'));
  });

  it("answers USPS's items it cannot forward, as an aggregator relays them, as the return starting, as Refused is", () => {
    for (const wording of ['Return to Sender Processed', 'Refused', 'Forward Expired', 'Forward Expired, SAMPLE CITY, CA 90000',
      'SAMPLE CITY,CA,90000, Forward Expired', 'Moved, Left no Address', 'MOVED, LEFT NO ADDRESS, SAMPLE CITY, CA 90000']) {
      expect(answer('unknown', null, wording), wording).toEqual(mapped('exception'));
    }
    // A forwarded item, and a bare forward or move, say nothing of a return.
    for (const wording of ['Forwarded', 'Forwarded, SAMPLE CITY, CA 90000', 'Forward', 'Moved', 'Forwarding Expired']) {
      expect(answer('unknown', null, wording), wording).toEqual(unknown);
    }
  });

  it("answers Thailand Post's scan codes, and leaves its call and COD payment out on purpose", () => {
    expect(answer('thailand-post', '3', 'Posting/Collection [ EXAMPLE Posting Center ]')).toEqual(mapped('accepted'));
    expect(answer('thailand-post', '31', 'Out for delivery [ EXAMPLE Post Office ]')).toEqual(mapped('out_for_delivery'));
    expect(answer('thailand-post', '28', 'Return to the origin post office')).toEqual(mapped('exception'));
    expect(answer('thailand-post', '57', 'Contact recipient')).toEqual(gap);
    expect(answer('thailand-post', '36', 'Successfully transfer money to seller')).toEqual(gap);
    // A final delivery reads its delivery result, and a utility row its status group.
    expect(answer('thailand-post', '35', 'Successful delivery [ EXAMPLE Post Office ]')).toEqual(unknown);
    expect(answer('thailand-post', '34', 'Item held,addressee notified due to Payment of charges')).toEqual(unknown);
    expect(answer('thailand-post', null, 'Contact recipient')).toEqual(unknown);
    expect(answer('thailand-post', 'toString', 'Synthetic scan')).toEqual(unknown);
  });

  it("answers NACEX's labels, and leaves its notices to the scans around them", () => {
    expect(answer('nacex', null, 'Aceptada')).toEqual(mapped('accepted'));
    expect(answer('nacex', null, 'En tránsito')).toEqual(mapped('in_transit'));
    expect(answer('nacex', null, 'Disponible en punto NACEX')).toEqual(mapped('ready_for_pickup'));
    expect(answer('nacex', null, 'Notificado')).toEqual(gap);
    expect(answer('nacex', null, 'Sin estado')).toEqual(gap);
    expect(answer('nacex', null, 'Synthetic label')).toEqual(unknown);
  });

  it("answers Austrian Post's arrival in the destination country by its code, with or without wording", () => {
    expect(answer('austrian-post', 'IMP', 'Tracking update')).toEqual(mapped('in_transit'));
    expect(answer('austrian-post', 'IMP', 'Sendung im Zielland angekommen')).toEqual(mapped('in_transit'));
    expect(answer('austrian-post', 'EXP', 'Tracking update')).toEqual(mapped('in_transit'));
    expect(answer('austrian-post', 'ANI', 'Tracking update')).toEqual(unknown);
  });

  it("answers Royal Mail's event codes, else its wording", () => {
    expect(answer('royal-mail', 'LOPPA', 'Sender advised item dropped off at parcel locker')).toEqual(mapped('accepted'));
    expect(answer('royal-mail', 'EVPPA', 'Accepted at Parcelshop')).toEqual(mapped('accepted'));
    expect(answer('royal-mail', 'EVKOP', 'Delivered')).toEqual(mapped('delivered'));
    // The destination's customs codes stage the scan whatever their wording.
    expect(answer('royal-mail', 'EVJIC', 'Synthetic scan')).toEqual(mapped('customs'));
    expect(answer('royal-mail', 'EVJBA', 'Synthetic scan')).toEqual(mapped('customs'));
    expect(answer('royal-mail', 'ZZZZZ', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('royal-mail', 'ZZZZZ', 'Synthetic scan')).toEqual(unknown);
  });

  it("answers UPS's parcel on its way to its first facility and DHL Express's supplementary data", () => {
    expect(answer('ups', 'AG', 'Package is in transit to a UPS facility')).toEqual(mapped('accepted'));
    expect(answer('dhl-express', 'EM', 'Supplementary information has been received and merged with applicable shipment data'))
      .toEqual(mapped('registered'));
    // A delivery booked for a later round is no round yet.
    expect(answer('dhl-express', null, 'Shipment is scheduled for delivery')).toEqual(mapped('in_transit'));
    // Huaya's tracker announces the shipment to the destination carrier after the flight's hand-over.
    expect(answer('huaya-express', null, 'Shipment Announced')).toEqual(mapped('in_transit'));
  });

  it("answers DHL by its wording in English and German, and leaves a forecast and unknown wording open", () => {
    expect(answer('dhl', null, 'The instruction data for this shipment have been provided by the sender to DHL electronically')).toEqual(mapped('registered'));
    expect(answer('dhl', null, 'Pick-up was successful.')).toEqual(mapped('accepted'));
    expect(answer('dhl', null, 'Die Sendung wurde im Briefzentrum bearbeitet.')).toEqual(mapped('in_transit'));
    expect(answer('dhl', null, 'The shipment has been loaded into the delivery vehicle')).toEqual(mapped('out_for_delivery'));
    expect(answer('dhl', null, 'Die Sendung wurde nicht erfolgreich zugestellt.')).toEqual(mapped('failed_attempt'));
    expect(answer('dhl', null, 'Die Sendung wurde erfolgreich zugestellt.')).toEqual(mapped('delivered'));
    expect(answer('dhl', null, 'The shipment will be delivered tomorrow')).toEqual(unknown);
    expect(answer('dhl', null, 'Synthetic note')).toEqual(unknown);
    expect(answer('dhl', null, 'Für diese Sendung wurde ein Liefertag als Empfangsoption vorgemerkt.')).toEqual(gap);
    expect(answer('dhl', null, 'A preferred location was designated as a reception option for this shipment.')).toEqual(gap);
    // Relayed by a provider, the same options are notices the providers leave out.
    expect(answer('unknown', null, 'A preferred location was designated as a reception option for this shipment.')).toEqual(gap);
    expect(answer('unknown', null, 'Für diese Sendung wurde ein Ablageort als Empfangsoption vorgemerkt')).toEqual(gap);
    // Hermes's note of a delivery address the recipient booked, for a parcel or its luggage service's luggage.
    expect(answer('unknown', null, 'Für die Lieferung wurde die Zustellung an eine Wunschadresse gebucht. Das Gepäck wird dorthin umgeleitet'))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    expect(answer('unknown', null, 'For the delivery, delivery to a desired address was booked. The luggage will be redirected there'))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    expect(answer('unknown', null, 'The luggage was prepared for onward shipment in Exampletown (Example County).')).toEqual(mapped('in_transit'));
    expect(answer('dhl', null, 'Die Paketumleitung wurde aufgrund Produkt/Service- Kombination nicht erlaubt storniert. Die Sendung wird an die Hausadresse zugestellt.'))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    // DHL Parcel Spain's warning of a delivery a working day later, on a parcel it hands to DHL abroad, is a forecast.
    expect(answer('dhl', 'MC', 'The expected delivery date might be postponed one working day'))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
  });

  it("answers GLS Germany and Switzerland by their wording, since a row keeps its event number, not its status", () => {
    for (const carrier of ['gls-de', 'gls-ch']) {
      expect(answer(carrier, null, 'The parcel has not been handed over to GLS.'), carrier).toEqual(mapped('registered'));
      expect(answer(carrier, '1.0', 'The parcel was handed over to GLS.'), carrier).toEqual(mapped('accepted'));
      expect(answer(carrier, null, 'The parcel has left the parcel center.'), carrier).toEqual(mapped('in_transit'));
      expect(answer(carrier, null, 'The parcel is expected to be delivered during the day.'), carrier).toEqual(mapped('out_for_delivery'));
      expect(answer(carrier, null, 'The parcel is ready for collection at the ParcelShop.'), carrier).toEqual(mapped('ready_for_pickup'));
      expect(answer(carrier, null, 'The parcel has been delivered.'), carrier).toEqual(mapped('delivered'));
      expect(answer(carrier, null, 'Handing over the parcel to the recipient at the GLS ParcelShop.'), carrier).toEqual(mapped('delivered'));
      expect(answer(carrier, null, 'The parcel label for the pickup has been produced.'), carrier).toEqual(mapped('registered'));
      expect(answer(carrier, null, 'The driver has received the order to pick up the parcel during the day'), carrier).toEqual(mapped('registered'));
      expect(answer(carrier, null, 'The pickup request has been cancelled as there were no goods to be picked up.'), carrier).toEqual(mapped('exception'));
      expect(answer(carrier, null, 'Synthetic note'), carrier).toEqual(unknown);
    }
  });

  it("answers GLS France by its event code, and leaves its delay, a failed attempt for a delivery event, out on purpose", () => {
    expect(answer('gls-fr', 'CON', 'Shipment information received')).toEqual(mapped('registered'));
    // A row an earlier release stored without wording is read by its code.
    expect(answer('gls-fr', 'CCO', 'GLS France tracking update')).toEqual(mapped('registered'));
    expect(answer('gls-fr', 'TRV', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('gls-fr', 'LIP', 'Ready for pickup at GLS ParcelShop')).toEqual(mapped('ready_for_pickup'));
    expect(answer('gls-fr', 'LIV', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('gls-fr', 'DEL', 'Delivery delayed')).toEqual(gap);
    expect(answer('gls-fr', 'ZZZ', 'GLS France tracking update')).toEqual(unknown);
    // A copy without the code reads by the description the adapter gave the code, where that description has one stage.
    expect(answer('gls-fr', null, 'Delivered')).toEqual(mapped('delivered'));
  });

  it("answers Poczta Polska and CTT Express by their scan codes", () => {
    expect(answer('poczta-polska', 'P_REJ_KN1', 'Electronic item data received')).toEqual(mapped('registered'));
    expect(answer('poczta-polska', 'P_ZWC', 'Customs service')).toEqual(mapped('customs'));
    expect(answer('poczta-polska', 'P_ND', 'In delivery')).toEqual(mapped('failed_attempt'));
    expect(answer('poczta-polska', 'P_D', 'Final delivery')).toEqual(mapped('delivered'));
    expect(answer('poczta-polska', 'P_ROZL_CEL', 'Synthetic settlement')).toEqual(gap);
    expect(answer('poczta-polska', null, 'Final delivery')).toEqual(unknown);
    expect(answer('ctt-express', '0000', 'Pendiente de recepción en CTT Express')).toEqual(mapped('registered'));
    expect(answer('ctt-express', '2310', 'Disponible en Punto Collectt Express')).toEqual(mapped('ready_for_pickup'));
    expect(answer('ctt-express', '2100', 'El envío fue entregado correctamente')).toEqual(mapped('delivered'));
    expect(answer('ctt-express', '9999', 'Synthetic scan')).toEqual(unknown);
  });

  it("answers UniUni by its state code and a Uni Store drop-off by its wording, and leaves 202 out on purpose", () => {
    expect(answer('uniuni', '190', 'Order received')).toEqual(mapped('registered'));
    expect(answer('uniuni', '211', 'Failed delivery attempt, returning to the warehouse')).toEqual(mapped('failed_attempt'));
    expect(answer('uniuni', '203', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('uniuni', null, 'Parcel dropped off at Uni Store')).toEqual(mapped('accepted'));
    expect(answer('uniuni', '202', 'Out for delivery')).toEqual(gap);
    // A cross-border shipper's notice under 202, which UniUni's own scans never word.
    expect(answer('uniuni', '202', 'Shipping information received. Your parcel is on its way to UniUni for delivery to you'))
      .toEqual(mapped('registered'));
    expect(answer('uniuni', null, 'Delivered')).toEqual(unknown);
  });

  it("answers Spring GDS by PostNL's domestic labels, and an international scan by the category stored with its number", () => {
    expect(answer('spring-gds', 'Z1', 'Shipment received by PostNL')).toEqual(mapped('accepted'));
    expect(answer('spring-gds', null, 'Driver is en route')).toEqual(mapped('out_for_delivery'));
    // PostNL's international item scans, as a universal provider relays them without their category.
    for (const description of ['The item is received by PostNL', 'The item is at the PostNL sorting center', 'The item is processed at the PostNL sorting center',
      'Item is nested to commercial bag']) {
      expect(answer('spring-gds', null, description), description).toEqual(mapped('in_transit'));
      expect(relayedWordingStage('spring-gds', description), description).toBe('in_transit');
    }
    expect(answer('spring-gds', '37/delivered', 'Shipment delivered')).toEqual(mapped('delivered'));
    expect(answer('spring-gds', '1233/pre-advised', 'Synthetic wording')).toEqual(mapped('registered'));
    // The label refines an overloaded category, as in the adapter.
    expect(answer('spring-gds', '74/processing', 'The item is out for delivery.')).toEqual(mapped('out_for_delivery'));
    expect(answer('spring-gds', '74/processing', 'Synthetic wording')).toEqual(mapped('accepted'));
    expect(answer('spring-gds', '9/undelivered', 'Undeliverable item, has been returned to shipper')).toEqual(mapped('returned'));
    // An international scan reads no domestic label, and an unknown category stays open.
    expect(answer('spring-gds', '9/future category', 'Driver is en route')).toEqual(unknown);
    // A scan stored with its number alone keeps no category: it reads only as a domestic label, such as PostNL's delivery
    // (observation code I01) and the parcel locker's notice after it (J23).
    expect(answer('spring-gds', '1233', 'Synthetic wording')).toEqual(unknown);
    expect(answer('spring-gds', '37', 'Shipment delivered')).toEqual(mapped('delivered'));
    expect(answer('spring-gds', 'J23', 'Shipment can be collected at the parcel locker')).toEqual(mapped('ready_for_pickup'));
  });

  it("answers Spring GDS by the domestic labels PostNL keeps for its analytics: the pre-advice, the postage check, the weighing abroad and a round's sort", () => {
    expect(answer('spring-gds', 'A98', 'Pre-alerted shipment enriched by PostNL management.')).toEqual(mapped('registered'));
    expect(answer('spring-gds', 'P13', 'Shipment checked. Additional payment completed')).toEqual(mapped('accepted'));
    expect(answer('spring-gds', 'X17', 'Shipment weighed and weight determined at IMEC.')).toEqual(mapped('in_transit'));
    expect(answer('spring-gds', null, 'Pre-alerted and sorted on journey')).toEqual(mapped('in_transit'));
    // The PIOS notice in the second of PostNL's receipt names no step, with its observation code or without.
    for (const code of ['A04', null]) expect(answer('spring-gds', code, 'PIOS notice')).toEqual(gap);
    expect(answer('spring-gds', '1/transit', 'PIOS notice')).toEqual(mapped('in_transit'));
    expect(relayedWordingStage('spring-gds', 'Shipment weighed and weight determined at IMEC.')).toBe('in_transit');
  });

  it("answers Amazon Shipping by the description it writes for a rule, and leaves an exception open", () => {
    expect(answer('amazon-shipping', 'CreationConfirmed', 'Shipment information received')).toEqual(mapped('registered'));
    expect(answer('amazon-shipping', 'Departed', 'Departed facility')).toEqual(mapped('in_transit'));
    expect(answer('amazon-shipping', 'OutForDelivery', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('amazon-shipping', 'Delivered', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('amazon-shipping', null, 'Returning to sender')).toEqual(mapped('exception'));
    expect(answer('amazon-shipping', 'ReadyForReturn', 'Returning to sender')).toEqual(mapped('exception'));
    expect(answer('amazon-shipping', 'Undeliverable', 'Undeliverable')).toEqual(mapped('exception'));
    expect(answer('amazon-shipping', 'Rejected', 'Shipment exception')).toEqual(unknown);
    expect(answer('amazon-shipping', null, 'Amazon Shipping update')).toEqual(unknown);
    // A customer's change to the shipment moves nothing.
    expect(answer('amazon-shipping', 'CustomerUpdate', 'Updated by the customer')).toEqual(gap);
  });

  it("answers Australia Post by its event code, and a delivery by the wording the adapter gives it", () => {
    expect(answer('australia-post', 'ADMIN-ER39', 'Shipping information received by Australia Post')).toEqual(mapped('registered'));
    expect(answer('australia-post', 'AFC-ER36', 'Synthetic acceptance')).toEqual(mapped('accepted'));
    expect(answer('australia-post', 'DD-ER15', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('australia-post', 'DD-ER99', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('australia-post', 'AFP-ER99', "It's on its way")).toEqual(unknown);
    // Its export clearance as a universal provider relays it, without the code.
    expect(answer('australia-post', null, 'Cleared and awaiting international departure')).toEqual(mapped('in_transit'));
  });

  it('answers an Australia Post scan stored with its milestone label as the adapter stages it', () => {
    // A listed code wins over its label; an unlisted one takes the label.
    expect(answer('australia-post', 'INT-0075/Delivered', 'Awaiting collection at Example Town')).toEqual(mapped('ready_for_pickup'));
    expect(answer('australia-post', "AFP-ER99/It's on its way", 'Synthetic wording')).toEqual(mapped('in_transit'));
    expect(answer('australia-post', 'AFP-ER99/It’s coming today', 'Synthetic wording')).toEqual(mapped('out_for_delivery'));
    expect(answer('australia-post', 'DD-ER99/Delivered', 'Delivered')).toEqual(mapped('delivered'));
    // Neither staged it, so its wording does not either.
    expect(answer('australia-post', 'XX-ER99/A future milestone', 'Delivered')).toEqual(unknown);
  });

  it("answers Paack by the description it writes, an aggregator's copy of its labels, and Evri's scans before the hand-over", () => {
    expect(answer('paack', null, 'Shipment registered')).toEqual(mapped('registered'));
    expect(answer('paack', null, 'Courier assigned')).toEqual(mapped('out_for_delivery'));
    expect(answer('paack', null, 'New delivery attempt scheduled')).toEqual(mapped('failed_attempt'));
    expect(answer('paack', null, "In Paack's distribution centre")).toEqual(mapped('accepted'));
    expect(answer('paack', null, 'Received at Evri')).toEqual(mapped('accepted'));
    expect(answer('paack', null, 'Shipment update')).toEqual(unknown);
  });

  it("answers Posti by its scan labels, and gives notifications no stage", () => {
    expect(answer('posti', null, 'The item has been delivered')).toEqual(mapped('delivered'));
    expect(answer('posti', null, 'Item is ready for a pick up')).toEqual(mapped('ready_for_pickup'));
    expect(answer('posti', null, 'Item accepted from transport')).toEqual(mapped('in_transit'));
    expect(answer('posti', null, 'We sent the recipient an email about the item.')).toEqual(gap);
  });

  it('answers Posti by the label a scan was stored with before its reason, never by the reason', () => {
    expect(answer('posti', null, 'Item is ready for a pick up. Synthetic reason for the change.')).toEqual(mapped('ready_for_pickup'));
    expect(answer('posti', null, 'The item has been delivered. Synthetic reason')).toEqual(mapped('delivered'));
    expect(answer('posti', null, 'We sent the recipient an email about the item. The item has been delivered.')).toEqual(gap);
  });

  it("answers DHL Express's wait for collection, missed delivery and return", () => {
    expect(answer('dhl-express', 'CC', 'Awaiting collection by the consignee')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dhl-express', 'ND', 'Delivery attempt could not be completed')).toEqual(mapped('failed_attempt'));
    expect(answer('dhl-express', 'RT', 'Returned to shipper')).toEqual(mapped('exception'));
    expect(answer('dhl-express', 'SM', 'Scheduled to depart on the next planned movement')).toEqual(mapped('in_transit'));
    expect(answer('dhl-express', null, 'Scheduled to depart on the next planned movement')).toEqual(mapped('in_transit'));
    // The web feed sends the same wording without a code.
    expect(answer('dhl-express', null, 'Awaiting collection by the consignee')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dhl-express', 'RT', 'Synthetic checkpoint')).toEqual(mapped('exception'));
  });

  it("answers STO's scan types by the wording stored for them, on the way out and back", () => {
    expect(answer('sto', '派件', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('sto', '发件', 'Departed for Example hub')).toEqual(mapped('in_transit'));
    expect(answer('sto', '签收', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('sto', '签收', 'Returned to the sender')).toEqual(mapped('returned'));
    expect(answer('sto', '派件', 'Out for delivery back to the sender')).toEqual(mapped('exception'));
    expect(answer('sto', '退回件', 'Return to the sender started')).toEqual(mapped('exception'));
    expect(answer('sto', '派件', 'Delivered')).toEqual(unknown);
    expect(answer('sto', '问题件', '问题件')).toEqual(unknown);
    expect(answer('sto', null, 'Delivered')).toEqual(unknown);
  });

  it("answers An Post's trace codes, narrowed by wording, and its delivery attempt by the website's wording", () => {
    expect(answer('an-post', '70', 'Your item is now available for collection')).toEqual(mapped('ready_for_pickup'));
    expect(answer('an-post', '35', 'We have received information about your incoming item from the sender')).toEqual(mapped('registered'));
    expect(answer('an-post', '83', 'Synthetic customs wording')).toEqual(mapped('customs'));
    // The app's broad in-transit and return categories take a narrower stage from wording.
    expect(answer('an-post', '1', 'Synthetic scan')).toEqual(mapped('in_transit'));
    expect(answer('an-post', '1', 'Your item is out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('an-post', '53', 'Synthetic scan')).toEqual(mapped('returned'));
    // Code 52 at a post office waits there for collection; at any other office it stays the app's sorting.
    expect(answer('an-post', '52', 'Your delivery is in SYNTHETIC TOWN, POST OFFICE')).toEqual(mapped('ready_for_pickup'));
    expect(answer('an-post', '52', 'Your delivery is in SYNTHETIC MAIL CENTRE')).toEqual(mapped('in_transit'));
    expect(answer('an-post', '16', 'Your item was delivered')).toEqual(mapped('delivered'));
    expect(answer('an-post', '16', 'We attempted to deliver your item')).toEqual(mapped('failed_attempt'));
    // Codes the map does not know, and wording without a code, stay open for review.
    expect(answer('an-post', '9999', 'Your item has been delivered')).toEqual(unknown);
    expect(answer('an-post', '014', 'Your item has been delivered')).toEqual(unknown);
    expect(answer('an-post', null, 'Your item has been delivered')).toEqual(unknown);
  });

  it("answers CTT's StateId codes, and leaves wording without one open", () => {
    expect(answer('ctt', '2', 'Aceite')).toEqual(mapped('accepted'));
    expect(answer('ctt', '10', 'Synthetic customs wording')).toEqual(mapped('customs'));
    expect(answer('ctt', '12', 'Entregue')).toEqual(mapped('delivered'));
    expect(answer('ctt', '3', 'Importação cancelada.')).toEqual(gap);
    expect(answer('ctt', '3', 'Synthetic cancellation')).toEqual(unknown);
    expect(answer('ctt', '99', 'Entregue')).toEqual(unknown);
    expect(answer('ctt', '02', 'Aceite')).toEqual(unknown);
    expect(answer('ctt', null, 'Aceite')).toEqual(unknown);
  });

  it("answers China Post by its scan code, and by the state label that replaced a scan's text", () => {
    expect(answer('china-post', '461', '已到达【美国】投递局')).toEqual(mapped('in_transit'));
    expect(answer('china-post', 'EXB', '出口海关/留存待验')).toEqual(mapped('customs'));
    // The code decides: a delivery attempt keeps its stage under the label 运送中.
    expect(answer('china-post', '542', '运送中')).toEqual(mapped('failed_attempt'));
    expect(answer('china-post', '711', '已退回')).toEqual(mapped('returned'));
    // An item still awaiting collection by the post is not taken in yet.
    expect(answer('china-post', '001', '待揽收')).toEqual(mapped('registered'));
    // The acceptance dated from the collector record has no code.
    expect(answer('china-post', null, '已揽收')).toEqual(mapped('accepted'));
    expect(answer('china-post', '999', '已签收')).toEqual(mapped('delivered'));
    // An unmapped code with the scan's own text is staged by a label the key does not hold.
    expect(answer('china-post', '999', '【美国】已妥投')).toEqual(unknown);
    // The English the adapter shows answers the same.
    expect(answer('china-post', '461', 'Arrived at the delivery office')).toEqual(mapped('in_transit'));
    expect(answer('china-post', null, 'Accepted')).toEqual(mapped('accepted'));
    expect(answer('china-post', '999', 'Awaiting collection')).toEqual(mapped('ready_for_pickup'));
    expect(answer('china-post', '999', 'Return to the sender pending')).toEqual(mapped('exception'));
    expect(answer('china-post', '999', 'Departed from a transit office abroad')).toEqual(mapped('in_transit'));
    expect(answer('china-post', '999', 'Held for a reason no label gives')).toEqual(unknown);
  });

  it('answers Old Dominion by its status, which is its provider code', () => {
    expect(answer('old-dominion', 'In Transit', 'Arrived at EXAMPLE CITY, ST (ABC)')).toEqual(mapped('in_transit'));
    expect(answer('old-dominion', 'Returned To Dock', 'Returned To Dock')).toEqual(mapped('in_transit'));
    expect(answer('old-dominion', 'Pickup Confirmed', 'Pickup Confirmed')).toEqual(mapped('registered'));
    expect(answer('old-dominion', 'Agent Handoff', 'Agent Handoff')).toEqual(mapped('out_for_delivery'));
    expect(answer('old-dominion', 'Delivery Confirmed', 'Delivery Confirmed')).toEqual(mapped('delivered'));
    expect(answer('old-dominion', 'Synthetic Status', 'Synthetic Status')).toEqual(unknown);
    // Every scan of the trace service carries its status.
    expect(answer('old-dominion', null, 'Delivered')).toEqual(unknown);
  });

  it("answers PPL by its event code alone, and leaves its cash-on-delivery steps out on purpose", () => {
    expect(answer('ppl', 'Delivered.Parcelshop', 'We have delivered the shipment to the pick-up point')).toEqual(mapped('ready_for_pickup'));
    expect(answer('ppl', 'Delivered', 'Synthetic wording')).toEqual(mapped('delivered'));
    // Several codes share one wording: the code decides.
    expect(answer('ppl', 'PreparingForDelivery', 'The shipment is in transit')).toEqual(mapped('in_transit'));
    expect(answer('ppl', 'BackToSender.Refused', 'Synthetic wording')).toEqual(mapped('exception'));
    expect(answer('ppl', 'Cod.Completed', 'Synthetic wording')).toEqual(gap);
    expect(answer('ppl', 'Synthetic.NewCode', 'We have delivered the shipment to the recipient')).toEqual(unknown);
    expect(answer('ppl', null, 'We have delivered the shipment to the recipient')).toEqual(unknown);
  });

  it("answers Shipter's flight out of the origin airport", () => {
    expect(answer('shipter', '', 'Depart origin airport')).toEqual(mapped('in_transit'));
  });

  it("answers Chronopost's export scans, Straightship's way between stations and 4PX's copy of SpeedX's", () => {
    expect(answer('chronopost', 'EE', "Colis en cours de traitement dans l'agence export")).toEqual(mapped('in_transit'));
    expect(answer('chronopost', 'TS', 'Colis en transit')).toEqual(mapped('in_transit'));
    expect(answer('chronopost', 'ST', 'Colis dédouané')).toEqual(mapped('in_transit'));
    expect(answer('straightship', '', 'Package is in transit to a Straightship station')).toEqual(mapped('in_transit'));
    expect(answer('four-px', '', 'In transit to destination facility')).toEqual(mapped('in_transit'));
  });

  it("answers Shouwu's line from its warehouse through Hong Kong and Europe to the local courier", () => {
    for (const [wording, stage] of [
      ['Arrived at Transit logistics facility', 'accepted'],
      ['Item inbound in sorting center', 'in_transit'],
      ['Item outbound in sorting center', 'in_transit'],
      ['Item is in transit in Hong Kong', 'in_transit'],
      ['Item is in transit in European', 'in_transit'],
      ['Item has started customs clearance process', 'customs'],
      ['Parcel on its way', 'in_transit'],
      // FedEx's scans in the United States after it collected the parcel, as Shouwu copies them.
      ['Arrived at FedEx location', 'in_transit'], ['Departed FedEx location', 'in_transit'],
      // A last mile in France naming its town before the milestone; the delivery carrier's acceptance moves the parcel on.
      ['Example, Sorting Center Inbound, Your shipment has arrived at sorting center', 'in_transit'],
      ['Example, Sorting Center Outbound, Your shipment has been processed at sorting center and ready for shipping', 'in_transit'],
      ['Example, Delivery Carrier Accepted, Your shipment has been accepted by delivery carrier', 'in_transit'],
      ['Example, Out for Delivery, Your shipment is out for delivery', 'out_for_delivery'],
      ['签收,example, Delivery Successful, Your shipment has been delivered successfully', 'delivered'],
    ] as const) expect(answer('shouwu', '', wording), wording).toEqual(mapped(stage));
  });

  it("answers Royal Mail's British partner through ePost Global, JS Express's delay note and GOFO's address exception", () => {
    for (const [code, wording, stage] of [
      ['DFSF', 'Departed Hub', 'in_transit'],
      ['PRID', 'Shipment Received in Depot', 'in_transit'],
      // Its code files the row as misrouted; ePost Global's wording is what happened.
      ['ISMI', 'Arrived in customs', 'customs'],
      ['PSDD', 'Shipment Departed Depot', 'in_transit'],
      ['DRFC', 'Ready for Collection', 'ready_for_pickup'],
    ] as const) expect(answer('epost-global', code, wording), wording).toEqual(mapped(stage));
    expect(answer('js-express', 'OIT', 'Parcel scan delays')).toEqual(mapped('in_transit'));
    expect(answer('gofo', '322', 'Incorrect/Insufficient Address, Additional Details Required for Delivery.')).toEqual(mapped('exception'));
    expect(answer('gofo', '225', 'Address Corrected.')).toEqual(mapped('in_transit'));
  });

  it('answers SF Express by its operation code, and code 99 by its remark', () => {
    expect(answer('sf-express', '10', 'The shipment has departed from the transit place【CN,EXAMPLE】, flight departure')).toEqual(mapped('in_transit'));
    expect(answer('sf-express', '11', 'The shipment has arrived at the transit place【CH,EXAMPLE】, flight arrival')).toEqual(mapped('in_transit'));
    for (const code of ['1105', '1106']) {
      expect(answer('sf-express', code, 'Shipment in transit at 【DE,EXAMPLE】, please wait in patience')).toEqual(mapped('in_transit'));
    }
    expect(answer('sf-express', '16', 'Under customs clearance, please wait patiently.')).toEqual(mapped('customs'));
    expect(answer('sf-express', '950', 'Synthetic scan')).toEqual(mapped('accepted'));
    expect(answer('sf-express', '80', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('sf-express', '99', 'The shipment is being returned.')).toEqual(mapped('exception'));
    // Codes 8000 and 70 are read by a reason the code does not carry, and 99 only by the remarks it knows.
    expect(answer('sf-express', '8000', 'Delivered')).toEqual(unknown);
    expect(answer('sf-express', '70', 'Synthetic scan')).toEqual(unknown);
    expect(answer('sf-express', '99', 'Synthetic notice')).toEqual(unknown);
    expect(answer('sf-express', null, 'Delivered')).toEqual(unknown);
  });

  it('answers Hermes Germany by its parcelStatus, and leaves the dropped delivery bookings out on purpose', () => {
    expect(answer('hermes-de', 'INTERNATIONAL_PUDO_READY_FOR_COLLECTION', 'The shipment is ready for pick up in a parcel shop/store.'))
      .toEqual(mapped('ready_for_pickup'));
    expect(answer('hermes-de', 'INTERNATIONAL_PUDO_NOT_COLLECTED', 'The shipment was not picked up in the parcel shop/store.'))
      .toEqual(mapped('exception'));
    expect(answer('hermes-de', 'INTERNATIONAL_UNDELIVERABLE', 'The shipment could not be delivered.')).toEqual(mapped('exception'));
    expect(answer('hermes-de', 'ANNOUNCED', 'Synthetic wording')).toEqual(mapped('registered'));
    expect(answer('hermes-de', 'INTERNATIONAL_TRANSIT', 'Die Sendung wird an Hermes weitergeleitet. Weitere Informationen folgen, sobald uns die Sendung erreicht hat.'))
      .toEqual(mapped('in_transit'));
    expect(answer('hermes-de', 'DELIVERED_NEIGHBOUR', 'Synthetic wording')).toEqual(mapped('delivered'));
    expect(answer('hermes-de', 'DELIVERED_PARCELBOX', 'Synthetic wording')).toEqual(mapped('ready_for_pickup'));
    expect(answer('hermes-de', 'EDL_BOOKED_PARCELSHOP', 'Für die Sendung wurde ein WunschPaketShop gebucht.')).toEqual(gap);
    expect(answer('hermes-de', 'EDL_BOOKED_DAY', 'Ein WunschTag für die Zustellung wurde gebucht.')).toEqual(gap);
    expect(answer('hermes-de', 'SYNTHETIC_CODE', 'The shipment was delivered.')).toEqual(unknown);
    expect(answer('hermes-de', null, 'The shipment was delivered.')).toEqual(unknown);
  });

  it('answers Canada Post by its scan code, else its wording, and leaves its notices and the signature out on purpose', () => {
    expect(answer('canada-post', '0198', 'Label correction applied')).toEqual(mapped('in_transit'));
    expect(answer('canada-post', '1301', 'Synthetic scan')).toEqual(mapped('accepted'));
    expect(answer('canada-post', '1410', 'Item held at post office at customer request')).toEqual(mapped('ready_for_pickup'));
    expect(answer('canada-post', '1410', 'Delivery on hold at customer request')).toEqual(mapped('in_transit'));
    expect(answer('canada-post', '9999', 'Item out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('canada-post', '1496', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('canada-post', '1496', 'Returned to sender')).toEqual(mapped('returned'));
    expect(answer('canada-post', '20', 'Signature available')).toEqual(gap);
    expect(answer('canada-post', '1200', 'Expected delivery date updated')).toEqual(gap);
    expect(answer('canada-post', '2001', 'Photo available')).toEqual(gap);
    expect(answer('canada-post', '9999', 'Synthetic scan')).toEqual(unknown);
    expect(answer('canada-post', null, 'Item out for delivery')).toEqual(unknown);
  });

  it('answers Yanwen by its wording, and a delivery by its milestone icon', () => {
    expect(answer('yanwen', null, 'Yanwen Pickup Scan')).toEqual(mapped('accepted'));
    expect(answer('yanwen', null, 'Package return, Received by shipper')).toEqual(mapped('returned'));
    expect(answer('yanwen', null, 'Import customs inspection')).toEqual(mapped('customs'));
    expect(answer('orian', '1-309586', 'המשלוח על שליח בדרך ליעד')).toEqual(mapped('out_for_delivery'));
    expect(answer('orian', null, 'המשלוח על שליח בדרך ליעד')).toEqual(mapped('out_for_delivery'));
    expect(answer('yanwen', null, 'Order Submited.')).toMatchObject({ kind: 'intentional_gap' });
    expect(answer('yanwen', null, 'Shipment order created')).toEqual(mapped('accepted'));
    expect(answer('yanwen', null, 'Your shipment has arrived at sorting center')).toEqual(mapped('in_transit'));
    expect(answer('yanwen', null, 'Votre colissimo va bientôt nous être confié ! il est en cours de préparation chez votre expéditeur.')).toEqual(mapped('registered'));
    expect(answer('yanwen', null, '【EXAMPLE】Arrived.')).toEqual(mapped('in_transit'));
    expect(answer('yanwen', 'LM40', 'Synthetic last-mile wording')).toEqual(mapped('delivered'));
    expect(answer('yanwen', 'XX10', 'Delivered.')).toEqual(mapped('delivered'));
    // Written before Yanwen's pickup scan.
    expect(answer('yanwen', null, 'Shipment information received')).toEqual(mapped('registered'));
    expect(answer('yanwen', 'XX10', 'Synthetic scan')).toEqual(unknown);
  });

  it('answers SpeedPAK by its English wording, the record of the last-mile carrier a notice', () => {
    for (const wording of ['LM Carrier: [Example Post] , LM tracking No.: [EXAMPLE0000000]', '尾程供应商:[Example Post] , 尾程跟踪号：[EXAMPLE0000000]',
      // The line as shown, without the reference the hand-off carries.
      'LM Carrier: [Example Post]']) {
      expect(answer('speedpak', null, wording)).toMatchObject({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    }
    expect(answer('speedpak', null, "Delivered. (Recipient's front door)")).toEqual(mapped('delivered'));
    expect(answer('speedpak', null, 'Package Received')).toEqual(mapped('accepted'));
    expect(answer('speedpak', null, 'Shipment Data Received')).toEqual(mapped('registered'));
    // The Chinese label that stages a last-mile carrier's wording is not kept on the scan.
    expect(answer('speedpak', null, 'PROCESSED THROUGH SORT FACILITY')).toEqual(unknown);
    expect(answer('speedpak', null, 'LM Carrier: [Example Post] , LM tracking No.: []')).toEqual(unknown);
    expect(answer('speedpak', 'ZZ', 'Package Received')).toEqual(unknown);
  });

  it('answers TIPSA by its labels and the Spanish wording rules it reads them with', () => {
    expect(answer('tipsa', null, 'PENDIENTE DE ENTREGAR A TIPSA')).toEqual(mapped('registered'));
    // The destination agency's reads are in transit, or out for delivery as it loads the van: the scan before decides.
    expect(answer('tipsa', null, 'LECTURA EN AGENCIA DESTINO EJEMPLO 01')).toEqual(gap);
    expect(answer('tipsa', null, 'LEIDO EN DESTINO')).toEqual(gap);
    expect(answer('tipsa', null, 'Ausente')).toEqual(mapped('failed_attempt'));
    expect(answer('tipsa', null, 'ENTREGADO')).toEqual(mapped('delivered'));
    expect(answer('tipsa', null, 'EL ENVÍO ESTÁ EN REPARTO.')).toEqual(mapped('out_for_delivery'));
    // A round missed for the address's data, a wait for arrival and the agency's hold after a missed round.
    expect(answer('tipsa', null, 'Faltan Datos / Datos incorrectos')).toEqual(mapped('failed_attempt'));
    expect(answer('tipsa', null, 'Pendiente de llegada')).toEqual(mapped('in_transit'));
    expect(answer('tipsa', null, 'DISPONIBLE')).toEqual(mapped('ready_for_pickup'));
    expect(answer('tipsa', null, 'Pendiente de recoger en Tipsa')).toEqual(mapped('ready_for_pickup'));
    // A delivery asked for at another address, and the read at another agency before it.
    expect(answer('tipsa', null, 'Solicitada en otra dirección')).toEqual(mapped('in_transit'));
    expect(answer('tipsa', null, 'LECTURA EN OTRA AGENCIA TIPSA CENTRAL 00')).toEqual(mapped('in_transit'));
    expect(answer('tipsa', null, 'Pendiente de recoger en Example')).toEqual(unknown);
    expect(answer('tipsa', 'ZZ', 'ENTREGADO')).toEqual(unknown);
  });

  it('answers YTO by its operation code, on the way out and back', () => {
    expect(answer('yto', '996', '冬运会安检')).toEqual(mapped('in_transit'));
    expect(answer('yto', '310', 'Picked up')).toEqual(mapped('accepted'));
    expect(answer('yto', '310', '业务员收件')).toEqual(mapped('accepted'));
    expect(answer('yto', '996', 'Security check')).toEqual(mapped('in_transit'));
    expect(answer('yto', '710', 'Out for delivery back to the sender')).toEqual(mapped('exception'));
    expect(answer('yto', '745', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('yto', '745', 'Returned to the sender')).toEqual(mapped('returned'));
    // Code 751 is read by a sign type the code does not carry.
    expect(answer('yto', '751', 'In a parcel locker or pickup station')).toEqual(unknown);
    expect(answer('yto', '999', 'Synthetic scan')).toEqual(unknown);
    expect(answer('yto', null, 'Delivered')).toEqual(unknown);
  });

  it.each(['app', '', 'india', '__proto__', 'constructor', 'toString', 'Unknown'])('does not know %s', (carrier) => {
    expect(answer(carrier, 'DLO', 'Delivered')).toEqual(unknown);
  });

  it('answers SEUR by its code and wording, and leaves its delay notices to the scans around them', () => {
    expect(answer('seur', 'LI521', 'el envío no se ha entregado porque la dirección de entrega está incompleta o errónea.')).toEqual(mapped('failed_attempt'));
    expect(answer('seur', 'LI511', 'el envío está pendiente de llegar a destino. en cuanto se reciba, actualizaremos la situación.')).toEqual(mapped('in_transit'));
    expect(answer('seur', 'LI582', 'el envío ha sufrido un retraso provocando una posible demora en la entrega. disculpa las molestias.')).toEqual(gap);
    expect(answer('seur', 'LI300', 'Any wording at all')).toEqual(gap);
    // The delay sentence under a code the map does not list.
    expect(answer('seur', 'LI533', 'el envío ha sufrido un retraso provocando una posible demora en la entrega. disculpa las molestias.')).toEqual(gap);
    expect(answer('seur', 'LI557', 'el envío ha sufrido un retraso provocando una posible demora en la entrega. disculpa las molestias.')).toEqual(gap);
    expect(answer('seur', 'LI521', 'el envío está entregado.')).toEqual(unknown);
  });

  it('answers USPS and Evri by their wording, and ZTO International by its code', () => {
    expect(answer('usps', null, 'shipping label printed at post office')).toEqual(mapped('registered'));
    expect(answer('usps', null, 'arrived at post office')).toEqual(mapped('in_transit'));
    expect(answer('evri', null, 'departed origin country')).toEqual(mapped('in_transit'));
    expect(answer('evri', null, 'departed')).toEqual(unknown);
    for (const [code, stage] of [['30', 'registered'], ['100', 'out_for_delivery'], ['375', 'in_transit'], ['415', 'in_transit'], ['-581', 'exception']] as const) {
      expect(answer('zto-international', code, 'Any wording at all'), code).toEqual(mapped(stage));
    }
  });

  it("answers BRT by its labels, and the leg of the partner that brought the parcel by that partner's map", () => {
    expect(answer('brt', null, 'ARRIVED AT DEPOT')).toEqual(mapped('in_transit'));
    expect(answer('brt', null, 'TURMOIL')).toEqual(mapped('exception'));
    expect(answer('brt', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('brt', null, 'Your parcel is on its way')).toEqual(unknown);
    expect(answer('brt', 'HUI', 'Your parcel arrived at our hub')).toEqual(mapped('in_transit'));
    expect(answer('brt', 'DB', "Colis déposé par l'expéditeur")).toEqual(mapped('accepted'));
    expect(answer('brt', 'SM', 'Destinataire informé par SMS ou mail')).toEqual(gap);
    expect(answer('brt', 'SPE', 'Any wording at all')).toEqual(gap);
    // DPD's transit wording moves the parcel once DPD has it, and its intake always gets a stage.
    expect(answer('brt', 'IN_TRANSIT', 'Your parcel is on its way')).toEqual({
      kind: 'intentional_gap',
      note: 'In the DPD leg before BRT it moves the parcel once DPD has taken it in, and the adapter reads it in transit then; before that the adapter leaves it without a stage.',
    });
    // The app reads a gap note that says the scan moves nothing as a notice keeping the stage before it, over the adapter's.
    for (const [carrier, code] of [['brt', 'IN_TRANSIT'], ['dpd', 'SPL']] as const) {
      expect(STATUS_MAPS[carrier]!.gaps.find((gap) => gap.code === code)?.note, code).not.toMatch(/no movement|moves? nothing|keeps? (?:the|its) stage/i);
    }
    expect(answer('brt', 'PARCEL_HANDED', 'Parcel handed to DPD')).toEqual(unknown);
    expect(answer('brt', 'ORI', 'Your parcel arrived at our depot')).toEqual(unknown);
  });

  it("answers MRW by its Spanish and Portuguese labels, and leaves its label for a status it does not know out on purpose", () => {
    expect(answer('mrw', null, 'Envío en reparto')).toEqual(mapped('out_for_delivery'));
    expect(answer('mrw', null, 'Envio entregue')).toEqual(mapped('delivered'));
    expect(answer('mrw', null, 'Actualización de seguimiento')).toEqual(gap);
    expect(answer('mrw', null, 'Envío retenido')).toEqual(unknown);
  });

  it('answers the steps lines relay from the carriers they hand parcels to, by their wording', () => {
    for (const [carrier, code, wording, stage] of [
      ['ups', null, "We've received a request from the sender to return the package.", 'exception'],
      ['wanbexpress', null, '【Musterstadt】Die Sendung ist bei【Musterhub】 angekommen.', 'in_transit'],
      ['wanbexpress', null, '【Musterstadt】Die Sendung hat【Musterhub】 verlassen. Weiterversand nach【Beispielhub】', 'in_transit'],
      ['shouwu', null, 'Out for Delivery, Expected Delivery by 9:00pm', 'out_for_delivery'],
      ['17feia', 'IN_TRANSIT', 'Delivered', 'delivered'],
      ['landmark-global', null, 'Parcel delivered', 'delivered'],
      ['yanwen', null, 'Scanned in at Buffalo china warehouse: [ABC]', 'in_transit'],
      ['aliexpress', 'GTMS_DELIVERING', 'Out for delivery', 'out_for_delivery'],
      ['stone3pl', null, 'Linehaul Agent Parcel departure in Transit Facility, Parcel Departure', 'in_transit'],
    ] as const) expect(answer(carrier, code, wording), `${carrier} ${wording}`).toEqual(mapped(stage));
    // A flight to come and a last-mile number booked move nothing.
    expect(answer('shouwu', null, 'Scheduled departure time of the flight: December 12st')).toEqual(gap);
    expect(answer('yanwen', null, '已预报. Tracking number：AB123456789，Carrier：SAMPLE')).toEqual(gap);
    // A code Shouwu's map doesn't list leaves the wording to be read.
    expect(answer('shouwu', 'NOTLISTED', 'Shipment onforwarded by delivery facility')).toEqual(mapped('in_transit'));
  });

  it('answers FedEx by its scan code, and by its wording a scan whose code it does not know or that has none', () => {
    expect(answer('fedex', 'AR', 'Arrived at FedEx location')).toEqual(mapped('in_transit'));
    expect(answer('fedex', 'HL', 'Synthetic wording')).toEqual(mapped('ready_for_pickup'));
    expect(answer('fedex', 'DL', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('fedex', 'XX', 'In FedEx possession — At FedEx location')).toEqual(mapped('accepted'));
    expect(answer('fedex', 'constructor', 'Shipment arriving On-Time')).toEqual(unknown);
    expect(answer('fedex', null, 'Arrived at FedEx location')).toEqual(mapped('in_transit'));
    expect(answer('fedex', null, 'In FedEx possession — At FedEx location')).toEqual(mapped('accepted'));
    expect(answer('fedex', null, 'On FedEx vehicle for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('fedex', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('fedex', null, 'Shipment arriving On-Time')).toEqual(unknown);
  });

  it("answers Mondial Relay by its French wording and InPost Spain by its codes, and leaves the last leg out on purpose", () => {
    expect(answer('mondial-relay', null, 'Colis pris en charge en Locker')).toEqual(mapped('accepted'));
    expect(answer('mondial-relay', null, 'Prise en charge de votre colis sur notre site logistique.')).toEqual(mapped('in_transit'));
    expect(answer('mondial-relay', null, 'Disponible dans votre Point Relais')).toEqual(mapped('ready_for_pickup'));
    expect(answer('mondial-relay', null, 'Retiré par le destinataire')).toEqual(mapped('delivered'));
    // Out for delivery only when a milestone is dated at it.
    expect(answer('mondial-relay', null, 'Colis en route vers le point de livraison')).toEqual(gap);
    // Wording no rule knows gets the parser's movement placeholder, not a stage of its own.
    expect(answer('mondial-relay', null, 'Votre colis est arrivé')).toEqual(unknown);
    expect(answer('mondial-relay', 'LMD.1002', 'Paquete en el destino')).toEqual(mapped('in_transit'));
    expect(answer('mondial-relay', 'LMD.1004', 'Listo para recoger en Punto Pack')).toEqual(mapped('ready_for_pickup'));
    expect(answer('mondial-relay', 'EOL.9999', 'Entregado')).toEqual(mapped('delivered'));
    expect(answer('mondial-relay', 'EOL.9999', 'Any wording at all')).toEqual(unknown);
  });

  it("answers InPost by the wording of the code that staged the scan, and leaves its redirect and delay notice out on purpose", () => {
    expect(answer('inpost', null, 'Collected by the Courier')).toEqual(mapped('accepted'));
    expect(answer('inpost', null, 'Handed over for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('inpost', null, 'Ready for collection')).toEqual(mapped('ready_for_pickup'));
    expect(answer('inpost', null, 'Returned to Sender')).toEqual(mapped('returned'));
    expect(answer('inpost', null, 'Delivered to your neighbour')).toEqual(mapped('delivered'));
    // A round whose point was full, and InPost UK's depot holding the parcel for collection.
    expect(answer('inpost', 'LMD.9022', "Point full, we'll be back")).toEqual(mapped('failed_attempt'));
    expect(answer('inpost', null, 'Ready to collect at the depot')).toEqual(mapped('ready_for_pickup'));
    expect(answer('inpost', 'EOL.1004', 'Synthetic wording')).toEqual(mapped('delivered'));
    // A scan the hub sent without wording keeps its code as its wording.
    expect(answer('inpost', null, 'EOL.1001')).toEqual(mapped('delivered'));
    expect(answer('inpost', null, 'INF.9001')).toEqual(unknown);
    expect(answer('inpost', null, 'Possible delivery delay')).toEqual(gap);
    expect(answer('inpost', null, 'Paczka przekierowana')).toEqual(gap);
    expect(answer('inpost', null, 'Something new')).toEqual(unknown);
  });

  it('answers an InPost scan stored with its code by the code, whatever its wording', () => {
    expect(answer('inpost', 'FMD.1001', 'Nadana przez Paczkomat')).toEqual(mapped('accepted'));
    expect(answer('inpost', 'EOL.1001', 'Synthetic wording')).toEqual(mapped('delivered'));
    expect(answer('inpost', 'LMD.3013', 'Synthetic wording')).toEqual(gap);
    expect(answer('inpost', 'INF.9001', 'Possible delivery delay')).toEqual(gap);
    expect(answer('inpost', 'NEW.9999', 'Ready for collection')).toEqual(unknown);
  });

  it('answers PostNord by its code, narrowed by the wording of a milestone or a hold', () => {
    expect(answer('postnord', 'EN_ROUTE', 'The shipment item has been dropped off by sender.')).toEqual(mapped('accepted'));
    expect(answer('postnord', 'EN_ROUTE', 'The delivery of the shipment item is in progress.')).toEqual(mapped('out_for_delivery'));
    expect(answer('postnord', 'EN_ROUTE', 'The transport of the shipment item has started.')).toEqual(mapped('in_transit'));
    expect(answer('postnord', 'STOPPED', 'The shipment item is being customs cleared by us.')).toEqual(mapped('customs'));
    expect(answer('postnord', 'STOPPED', 'The shipment item has been stopped during transport')).toEqual(mapped('exception'));
    // Put in store, an item keeps the stage it had.
    expect(answer('postnord', 'STOPPED', 'The shipment item has been stored.')).toEqual(gap);
    expect(answer('postnord', 'AVAILABLE_FOR_DELIVERY', 'The shipment item has been delivered to a service point.')).toEqual(mapped('ready_for_pickup'));
    expect(answer('postnord', 'DELIVERED', 'The shipment item has been delivered.')).toEqual(mapped('delivered'));
    // OTHER moves the parcel only when its wording names a milestone.
    expect(answer('postnord', 'OTHER', 'Your item is being processed at our sorting center.')).toEqual(mapped('in_transit'));
    expect(answer('postnord', 'OTHER', 'Any wording at all')).toEqual(unknown);
    // Without a code, only a milestone's or a hold's own wording stages a scan.
    expect(answer('postnord', null, 'The delivery of the shipment item is in progress.')).toEqual(mapped('out_for_delivery'));
    expect(answer('postnord', null, 'The shipment item has been delivered.')).toEqual(unknown);
  });

  it("answers Colis Privé by its French wording, a missed delivery before the delivery it names", () => {
    expect(answer('colis-prive', null, "Votre colis est en cours de préparation par l'expéditeur.")).toEqual(mapped('registered'));
    expect(answer('colis-prive', null, 'Votre colis est arrivé sur notre agence régionale de distribution.')).toEqual(mapped('in_transit'));
    expect(answer('colis-prive', null, 'Votre colis est en cours de distribution par le livreur')).toEqual(mapped('out_for_delivery'));
    expect(answer('colis-prive', null, 'Nous avons tenté de livrer votre colis.')).toEqual(mapped('failed_attempt'));
    expect(answer('colis-prive', null, 'Votre colis a été livré.')).toEqual(mapped('delivered'));
    expect(answer('colis-prive', null, 'Un nouveau libellé du transporteur')).toEqual(unknown);
  });

  it('answers DPD UK by its own wording, then the shared rules, as the parser reads its scans', () => {
    expect(answer('dpd-uk', null, "We've received your order details, but have not yet received your parcel")).toEqual(mapped('registered'));
    expect(answer('dpd-uk', null, 'Your parcel has been dropped off at a DPD Pickup Shop')).toEqual(mapped('accepted'));
    expect(answer('dpd-uk', null, 'The parcel is undergoing customs clearance')).toEqual(mapped('customs'));
    expect(answer('dpd-uk', null, 'Your parcel will be with you today ')).toEqual(mapped('out_for_delivery'));
    expect(answer('dpd-uk', null, 'Your parcel is waiting for you at home (left in safe place)')).toEqual(mapped('delivered'));
    expect(answer('dpd-uk', null, 'Your delivery has been cancelled, please contact Example Merchant for further details')).toEqual(mapped('exception'));
    expect(answer('dpd-uk', null, 'The parcel has been delivered back to the sender')).toEqual(mapped('returned'));
    // Its notices get no stage: gaps, the dated ones too, that keep the stage before them.
    for (const notice of ['A notification has been sent to advise you when the delivery will take place',
      'As requested, your parcel will now be delivered on Thu 05 November 2026 at 11:00',
      'The parcel will now be delivered on an alternative date as requested']) {
      expect(answer('dpd-uk', null, notice)).toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    }
    // Relayed by Ship24, the other day the recipient asked for is a notice too.
    expect(answer('unknown', null, 'The parcel will now be delivered on an alternative date as requested'))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    // Chunghwa Post's expected arrival in the destination country, as a provider relays it, is a forecast.
    expect(answer('unknown', null, '預計抵達寄達國')).toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/forecast/) });
    for (const [carrier, description, stage] of [
      ['hongkong-post', 'Presented to customs', 'customs'],
      ['straightship', 'Delivery in progress-Address Issue (please e-mail to make arrangement)', 'exception'],
      ['whatsship', 'Shipping Label Created', 'registered'], ['ptt', 'Sevk Edildi', 'in_transit'],
      ['lingdong', 'Arrived at the sorting center', 'in_transit'],
      ['jetspeed', 'Customs clearance unsuccessful due to missing documents.', 'customs'], ['dhlink', '抵达待拆板', 'in_transit'],
    ] as const) expect(answer(carrier, null, description), carrier).toEqual({ kind: 'mapped', stage });
  });

  it("answers Packeta by its event sentences, and not by the parcel's status wording", () => {
    expect(answer('packeta', null, 'We are aware of your parcel and are waiting for the sender to hand it over to us.')).toEqual(mapped('registered'));
    // The first receipt; the adapter reads a later one, or one after the parcel set off for the depot, in transit.
    expect(answer('packeta', null, 'We have successfully received the parcel for transport. DEPO Example')).toEqual(mapped('accepted'));
    expect(answer('packeta', null, 'The parcel is ready for pickup. Z-BOX Example 1')).toEqual(mapped('ready_for_pickup'));
    expect(answer('packeta', null, 'The parcel is with you. Thank you, and we look forward to next time.')).toEqual(mapped('delivered'));
    expect(answer('packeta', null, 'We have returned the parcel back to the sender.')).toEqual(mapped('returned'));
    // The packetStatusId and its wording stage the parcel, never a scan.
    expect(answer('packeta', '3', 'The package has been delivered')).toEqual(unknown);
    expect(answer('packeta', null, 'Synthetic sentence')).toEqual(unknown);
  });

  it("answers Evri UK by its scan's rail and tracking point, and a scan stored without its rail by the wording of a delivery", () => {
    // A ParcelShop arrival is a drop-off on one rail and ready for pickup on another.
    expect(answer('evri-uk', '2/ARRIVED_PARCELSHOP', 'Synthetic scan')).toEqual(mapped('accepted'));
    expect(answer('evri-uk', '4_SHOP/ARRIVED_PARCELSHOP', 'Synthetic scan')).toEqual(mapped('ready_for_pickup'));
    expect(answer('evri-uk', '4_COURIER/NOT_DELIVERED_BUSINESS_CLOSED', 'Synthetic scan')).toEqual(mapped('failed_attempt'));
    expect(answer('evri-uk', '3/LOCAL_DEPOT', 'At the local depot')).toEqual(mapped('in_transit'));
    expect(answer('evri-uk', '5_COURIER/LEFT_GARAGE', 'Delivered')).toEqual(mapped('delivered'));
    // A rail the adapter does not know reaches the review, whatever its wording.
    expect(answer('evri-uk', 'SYNTHETIC_RAIL/SYNTHETIC_POINT', 'Delivered')).toEqual(unknown);
    expect(answer('evri-uk', 'LEFT_GARAGE', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('evri-uk', null, 'Delivered')).toEqual(mapped('delivered'));
    for (const [code, wording] of [['ARRIVED_PARCELSHOP', 'Synthetic scan'], ['COURIER_DELIVERY', 'Out for delivery'], ['SYNTHETIC_POINT', 'Delivery update']] as const) {
      expect(answer('evri-uk', code, wording), code).toEqual(unknown);
    }
    expect(answer('evri-uk', null, 'Out for delivery')).toEqual(unknown);
  });

  it("answers Correios by its code and subtype", () => {
    expect(answer('correios-br', 'BDE/01', 'Objeto entregue ao destinatário')).toEqual(mapped('delivered'));
    expect(answer('correios-br', 'OEC/01', 'Objeto saiu para entrega ao destinatário')).toEqual(mapped('out_for_delivery'));
    expect(answer('correios-br', 'BDE/20', 'Carteiro não atendido')).toEqual(mapped('failed_attempt'));
    expect(answer('correios-br', 'FC/16', 'Necessidade de informar CPF/CNPJ do destinatário')).toEqual(mapped('customs'));
    expect(answer('correios-br', 'FC/40', 'Objeto em processo de identificação do código de classificação do produto')).toEqual(mapped('customs'));
    expect(answer('correios-br', 'PAR/12', 'Informações prestadas pelo cliente em análise')).toEqual(mapped('customs'));
    expect(answer('correios-br', 'PAR/18', 'Objeto recebido na unidade de exportação no país de origem')).toEqual(mapped('in_transit'));
    expect(answer('correios-br', 'XX/99', 'Objeto em trânsito')).toEqual(unknown);
    // A universal provider's copy, without Correios's code, by the wording of a recorded code.
    expect(answer('correios-br', null, 'Objeto entregue ao destinatário')).toEqual(mapped('delivered'));
    expect(answer('correios-br', 'InfoReceived', 'Objeto postado')).toEqual(mapped('accepted'));
    expect(answer('correios-br', null, 'Objeto em trânsito')).toEqual(unknown);
  });

  it("answers DHL eCommerce by the wording its adapter reads, and leaves what only UTAPI's status code stages open", () => {
    expect(answer('dhl-ecommerce', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('dhl-ecommerce', null, 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dhl-ecommerce', null, 'Label created')).toEqual(mapped('registered'));
    expect(answer('dhl-ecommerce', null, 'Tendered to delivery service provider')).toEqual(mapped('in_transit'));
    expect(answer('dhl-ecommerce', null, 'Returned to sender')).toEqual(mapped('exception'));
    expect(answer('dhl-ecommerce', null, 'Synthetic scan wording')).toEqual(unknown);
  });

  it('answers DHL eCommerce Netherlands by its code, and a copy without one by the wording the tracking page gives a code', () => {
    expect(answer('dhl-ecommerce-nl', 'DELIVERED_AT_NEIGHBOURS', 'Delivered at the neighbours')).toEqual(mapped('delivered'));
    expect(answer('dhl-ecommerce-nl', 'DELIVERED_AT_ACCESSPOINT', 'Delivered at DHL ServicePoint')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dhl-ecommerce-nl', null, 'Delivered at DHL ServicePoint')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dhl-ecommerce-nl', null, 'Address details corrected')).toEqual(mapped('in_transit'));
    // Four codes word a courier's collection alike, at two stages.
    expect(answer('dhl-ecommerce-nl', null, 'Picked up at DHL ServicePoint by the courier')).toEqual(unknown);
    // A code the list does not know was staged by its category, which is not stored.
    expect(answer('dhl-ecommerce-nl', 'SYNTHETIC_CODE', 'Synthetic code')).toEqual(unknown);
  });

  it('answers Nova Poshta by its movement code, and leaves the codes a return shares out on purpose', () => {
    expect(answer('nova-poshta', '4', 'Synthetic movement')).toEqual(mapped('accepted'));
    expect(answer('nova-poshta', '7', 'Synthetic movement')).toEqual(mapped('ready_for_pickup'));
    expect(answer('nova-poshta', '101', 'Synthetic movement')).toEqual(mapped('out_for_delivery'));
    expect(answer('nova-poshta', '115', 'Synthetic movement')).toEqual(mapped('customs'));
    expect(answer('nova-poshta', '10', 'Synthetic movement')).toEqual(mapped('delivered'));
    expect(answer('nova-poshta', '9', 'Synthetic movement')).toEqual(gap);
    expect(answer('nova-poshta', '102', 'Synthetic movement')).toEqual(mapped('exception'));
    expect(answer('nova-poshta', '999', 'Synthetic movement')).toEqual(unknown);
    expect(answer('nova-poshta', null, 'Synthetic movement')).toEqual(unknown);
  });

  it("answers Swiss Post Cargo by its wording and codes, without the adapter's in-transit default", () => {
    expect(answer('swiss-post-cargo', 'DLV', 'Sendung')).toEqual(mapped('delivered'));
    expect(answer('swiss-post-cargo', null, 'Zugestellt')).toEqual(mapped('delivered'));
    expect(answer('swiss-post-cargo', 'SCA', 'Sendung')).toEqual(mapped('out_for_delivery'));
    expect(answer('swiss-post-cargo', 'NTF', 'Sendung')).toEqual(mapped('registered'));
    expect(answer('swiss-post-cargo', 'RFS', 'Sendung')).toEqual(mapped('accepted'));
    expect(answer('swiss-post-cargo', 'XYZ', 'Retour an Absender')).toEqual(mapped('returned'));
    expect(answer('swiss-post-cargo', 'XYZ', 'Sortierung')).toEqual(unknown);
  });

  it("answers SunYou by its event code, and leaves a code it does not list open", () => {
    expect(answer('sunyou', 'PreAlert', 'Synthetic scan')).toEqual(mapped('registered'));
    expect(answer('sunyou', 'InboundScan', 'Synthetic scan')).toEqual(mapped('accepted'));
    expect(answer('sunyou', 'ClearanceProcess', 'Synthetic scan')).toEqual(mapped('customs'));
    expect(answer('sunyou', 'SyntheticCode', 'Synthetic scan')).toEqual(unknown);
    expect(answer('sunyou', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers Japan Post by its exact English labels", () => {
    expect(answer('japan-post', null, 'Posting/Collection')).toEqual(mapped('accepted'));
    expect(answer('japan-post', null, 'Item out for physical delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('japan-post', null, 'Absence. Attempted delivery.')).toEqual(mapped('failed_attempt'));
    expect(answer('japan-post', null, 'Final delivery')).toEqual(mapped('delivered'));
    expect(answer('japan-post', null, 'Final delivery soon')).toEqual(unknown);
  });

  it("answers Hermes Einrichtungs-Service's wording through the id it is recorded with", () => {
    expect(answer('hermes', null, 'Deine Sendung wurde elektronisch angekündigt. Weitere Informationen folgen in Kürze.')).toEqual(mapped('registered'));
    expect(answer('hermes', null, 'Du hast den Liefertermin bestätigt.')).toEqual(mapped('in_transit'));
    expect(answer('hermes', null, 'Deine Sendung wurde erfolgreich zugestellt.')).toEqual(mapped('delivered'));
    expect(answer('hermes', null, 'Eine neue Formulierung')).toEqual(unknown);
  });

  it('answers Purolator by its code', () => {
    expect(answer('purolator', '3010', 'Label information electronically submitted')).toEqual(mapped('registered'));
    expect(answer('purolator', '2300', 'Picked up by Purolator')).toEqual(mapped('accepted'));
    expect(answer('purolator', '9250', 'Attempted delivery - receiver unavailable')).toEqual(mapped('failed_attempt'));
    expect(answer('purolator', '9000', 'Shipment delivered')).toEqual(mapped('delivered'));
    expect(answer('purolator', '0001', 'Synthetic scan')).toEqual(unknown);
    expect(answer('purolator', null, 'Shipment delivered')).toEqual(unknown);
  });

  it('answers Relais Colis by its French sentence, and leaves a return it only announces open', () => {
    expect(answer('relais-colis', null, 'Colis pris en charge')).toEqual(mapped('in_transit'));
    expect(answer('relais-colis', null, 'Colis en cours de livraison')).toEqual(mapped('out_for_delivery'));
    expect(answer('relais-colis', null, 'Colis retiré par le destinataire')).toEqual(mapped('delivered'));
    expect(answer('relais-colis', null, 'Votre colis sera retourné')).toEqual(unknown);
    expect(answer('relais-colis', null, 'Une phrase inconnue')).toEqual(unknown);
  });

  it('answers Yamato by its exact labels', () => {
    expect(answer('yamato', null, '荷物受付')).toEqual(mapped('accepted'));
    expect(answer('yamato', null, '発送済み')).toEqual(mapped('in_transit'));
    expect(answer('yamato', null, '配達完了')).toEqual(mapped('delivered'));
    expect(answer('yamato', null, '配達予定')).toEqual(unknown);
  });

  it('answers Korea Post by its exact labels, English or Korean', () => {
    expect(answer('korea-post', null, 'Posting/Collection')).toEqual(mapped('accepted'));
    expect(answer('korea-post', null, 'Ready for customs clearance')).toEqual(mapped('customs'));
    expect(answer('korea-post', null, '배달준비')).toEqual(mapped('out_for_delivery'));
    expect(answer('korea-post', null, 'Delivery complete')).toEqual(mapped('delivered'));
    expect(answer('korea-post', null, 'Delivery complete soon')).toEqual(unknown);
  });

  it("answers Planzer by its labels, its \"Shipped\" stored as the delivery it means", () => {
    expect(answer('planzer', null, 'Recorded')).toEqual(mapped('registered'));
    expect(answer('planzer', null, 'In delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('planzer', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('planzer', null, 'Not delivered – A delivery card has been deposited')).toEqual(mapped('failed_attempt'));
    expect(answer('planzer', null, 'Zugestellt.')).toEqual(mapped('delivered'));
    expect(answer('planzer', null, 'Versandt')).toEqual(unknown);
  });

  it('answers Estafeta by its Spanish wording', () => {
    expect(answer('estafeta', null, 'Recibido por Estafeta')).toEqual(mapped('accepted'));
    expect(answer('estafeta', null, 'En tránsito')).toEqual(mapped('in_transit'));
    expect(answer('estafeta', null, 'En proceso de entrega a domicilio')).toEqual(mapped('out_for_delivery'));
    expect(answer('estafeta', null, 'Entregado')).toEqual(mapped('delivered'));
    expect(answer('estafeta', null, 'Una frase nueva')).toEqual(unknown);
    expect(answer('estafeta', null, 'POSIBLE DEMORA EN LA ENTREGA POR LLUVIAS')).toEqual(gap);
  });

  it("leaves Estafeta's mark that the parcel is fragile or for special handling as a notice", () => {
    expect(answer('estafeta', null, 'ITEM FRAGIL O DE MANEJO ESPECIAL')).toEqual(gap);
    expect(answer('estafeta', null, 'Item frágil o de manejo especial')).toEqual(gap);
  });

  it("answers La Poste's sentences as Shouwu relays them, without the apostrophes, and the new last-mile lines", () => {
    expect(answer('shouwu', null, 'FR, Votre envoi na pas pu être distribué ce jour. Un avis de passage a été déposé par le facteur dans votre boîte aux lettres.,Exemple'))
      .toEqual(mapped('failed_attempt'));
    expect(answer('shouwu', null, 'FR, Votre envoi na pas pu être distribué ce jour en raison dune situation indépendante de notre volonté. Il sera remis en distribution au plus tôt.,Exemple'))
      .toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'FR, Votre envoi na pas pu être distribué ce jour. Il sera remis en distribution au plus tôt. Nous vous prions daccepter nos excuses.,运输中'))
      .toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'Loaded to movement / tour vehicle(return to sender)')).toEqual(mapped('exception'));
    expect(answer('shouwu', null, 'Customs clearance completed, awaiting warehouse delivery')).toEqual(mapped('in_transit'));
    expect(answer('dpd-pl', null, 'Redirection to other depot')).toEqual(mapped('in_transit'));
    expect(answer('dpd-pl', null, 'Return to the sender')).toEqual(mapped('exception'));
    expect(answer('yunexpress', null, 'Arrived at Post Office')).toEqual(mapped('in_transit'));
  });

  it("answers Intelcom by its code, and leaves a code it does not know open", () => {
    expect(answer('intelcom', '105', 'Synthetic label')).toEqual(mapped('accepted'));
    expect(answer('intelcom', '300', 'Synthetic label')).toEqual(mapped('out_for_delivery'));
    expect(answer('intelcom', '601', 'Synthetic label')).toEqual(mapped('delivered'));
    expect(answer('intelcom', '999', 'Delivered')).toEqual(unknown);
    expect(answer('intelcom', null, 'Synthetic label')).toEqual(unknown);
  });

  it("answers Landmark Global by its own labels", () => {
    expect(answer('landmark-global', null, 'Shipment Data Uploaded')).toEqual(mapped('registered'));
    expect(answer('landmark-global', null, 'Out for Delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('landmark-global', null, 'Out For Delivery To Courier')).toEqual(mapped('in_transit'));
    expect(answer('landmark-global', null, 'Item deposited to local postal operator')).toEqual(mapped('in_transit'));
    expect(answer('landmark-global', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('landmark-global', null, 'A partner wording')).toEqual(unknown);
  });

  it("answers Pos Malaysia by a summary's own wording, and the delivery its parcel status adds", () => {
    expect(answer('pos-malaysia', null, 'Collected')).toEqual(mapped('accepted'));
    expect(answer('pos-malaysia', 'SYNTHETIC', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('pos-malaysia', null, 'Your parcel has been presented to the Customs Authority for inspection')).toEqual(mapped('customs'));
    expect(answer('pos-malaysia', 'DELIVERED', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('pos-malaysia', 'SYNTHETIC', 'Synthetic process text')).toEqual(unknown);
  });

  it('answers Singapore Post by its event code', () => {
    expect(answer('singapore-post', 'IR', 'Synthetic scan')).toEqual(mapped('registered'));
    expect(answer('singapore-post', 'HC', 'Synthetic scan')).toEqual(mapped('customs'));
    expect(answer('singapore-post', 'AL', 'Synthetic scan')).toEqual(mapped('out_for_delivery'));
    expect(answer('singapore-post', 'FD', 'Synthetic scan')).toEqual(mapped('delivered'));
    expect(answer('singapore-post', 'ZZ', 'Synthetic scan')).toEqual(unknown);
    expect(answer('singapore-post', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers The Courier Guy by its status code, and a copy by the wording the parser writes for one", () => {
    expect(answer('the-courier-guy', 'collected', 'Collected')).toEqual(mapped('accepted'));
    expect(answer('the-courier-guy', 'in-locker', 'In locker')).toEqual(mapped('ready_for_pickup'));
    expect(answer('the-courier-guy', 'delivered', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('the-courier-guy', null, 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('the-courier-guy', 'synthetic-code', 'Synthetic code')).toEqual(unknown);
  });

  it("answers SPX Philippines by its tracking code or a legacy row's status name", () => {
    expect(answer('spx-ph', 'F000', 'Synthetic scan')).toEqual(mapped('registered'));
    expect(answer('spx-ph', 'F600', 'Synthetic scan')).toEqual(mapped('out_for_delivery'));
    expect(answer('spx-ph', 'F980', 'Synthetic scan')).toEqual(mapped('delivered'));
    expect(answer('spx-ph', 'OnHold', 'Synthetic scan')).toEqual(mapped('exception'));
    expect(answer('spx-ph', 'F777', 'Delivered')).toEqual(unknown);
  });

  it("answers Yunda by its Chinese label, and a return leg by the wording the parser gives it", () => {
    expect(answer('yunda', '已揽件', 'Picked up')).toEqual(mapped('accepted'));
    expect(answer('yunda', '派送中', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('yunda', '已签收', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('yunda', '已签收', 'Returned to the sender')).toEqual(mapped('returned'));
    expect(answer('yunda', '待取件', 'Ready for pickup on its way back')).toEqual(mapped('exception'));
    expect(answer('yunda', '退回签收', 'Returned to the sender')).toEqual(mapped('returned'));
    expect(answer('yunda', '示例状态', 'Synthetic label')).toEqual(unknown);
    expect(answer('yunda', null, 'Delivered')).toEqual(unknown);
  });

  it("answers Xpressbees by its state wording, and leaves a bare delivery open on purpose", () => {
    expect(answer('xpressbees', 'SYN', 'Picked Up')).toEqual(mapped('accepted'));
    expect(answer('xpressbees', 'SYN', 'Out for Delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('xpressbees', 'SYN', 'RTO Delivered')).toEqual(mapped('returned'));
    // The return's own delivery when the row's category is a return to origin.
    expect(answer('xpressbees', 'SYN', 'Delivered')).toEqual(unknown);
    expect(answer('xpressbees', null, 'Delivered')).toEqual(gap);
    expect(answer('xpressbees', 'SYN', 'Shipment is on its way')).toEqual(unknown);
  });

  it("answers Ninja Van by its event type, and leaves a delivery open on purpose", () => {
    expect(answer('ninja-van', 'HUB_INBOUND_SCAN', 'hub inbound scan')).toEqual(mapped('in_transit'));
    expect(answer('ninja-van', 'RTS', 'rts')).toEqual(mapped('exception'));
    // The return's delivery, or a problem on the way back, by a marker the stored scan does not keep.
    expect(answer('ninja-van', 'DELIVERY_SUCCESS', 'delivery success')).toEqual(gap);
    expect(answer('ninja-van', 'SYNTHETIC_TYPE', 'synthetic type')).toEqual(unknown);
  });

  it("answers Spee-Dee by its activity", () => {
    expect(answer('spee-dee', null, 'ARRIVAL SCAN')).toEqual(mapped('in_transit'));
    expect(answer('spee-dee', null, 'OUT FOR DELIVERY')).toEqual(mapped('out_for_delivery'));
    expect(answer('spee-dee', null, 'DELIVERED')).toEqual(mapped('delivered'));
    expect(answer('spee-dee', null, 'DEPARTURE SCAN')).toEqual(unknown);
  });

  it('answers Aramex by its exact wording, and leaves its notes out on purpose', () => {
    expect(answer('aramex', null, 'The shipment has been delivered')).toEqual(mapped('delivered'));
    expect(answer('aramex', null, 'Shipment collected from the shipper')).toEqual(mapped('accepted'));
    expect(answer('aramex', null, 'The shipment is currently going through customs inspection')).toEqual(mapped('customs'));
    expect(answer('aramex', null, 'The delivery address has been updated')).toEqual(mapped('in_transit'));
    expect(answer('aramex', null, 'Customer ID received')).toEqual(gap);
    expect(answer('aramex', null, 'Shipment charges paid')).toEqual(gap);
    expect(answer('aramex', null, 'Synthetic scan wording')).toEqual(unknown);
  });

  it('answers Blue Dart by its scan wording, in any case', () => {
    expect(answer('blue-dart', null, 'Shipment Picked Up')).toEqual(mapped('accepted'));
    expect(answer('blue-dart', null, 'Pickup Employee Is Out To P/U Shipment')).toEqual(mapped('registered'));
    expect(answer('blue-dart', null, 'SHIPMENT OUT FOR DELIVERY')).toEqual(mapped('out_for_delivery'));
    expect(answer('blue-dart', null, 'Cnee Refused Id/Otp Not Shared-Incorrect')).toEqual(mapped('failed_attempt'));
    expect(answer('blue-dart', null, 'Shipment Returned Back To Shipper')).toEqual(mapped('returned'));
    expect(answer('blue-dart', null, 'Synthetic scan wording')).toEqual(unknown);
  });

  it('answers Bring by its event code, a deviation by the cause its wording names, and leaves notices out on purpose', () => {
    expect(answer('bring-posten', 'HANDED_IN', 'Handed in')).toEqual(mapped('accepted'));
    expect(answer('bring-posten', 'TRANSPORT_TO_RECIPIENT', 'Out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('bring-posten', 'DELIVERED_SENDER', 'Returned to sender')).toEqual(mapped('returned'));
    expect(answer('bring-posten', 'DEVIATION', 'Handed in after the deadline')).toEqual(mapped('accepted'));
    expect(answer('bring-posten', 'DEVIATION', 'Delayed')).toEqual(mapped('in_transit'));
    expect(answer('bring-posten', 'DEVIATION', 'Delivery exception')).toEqual(mapped('exception'));
    expect(answer('bring-posten', 'DELIVERY_CHANGED', 'Delivery details changed')).toEqual(gap);
    expect(answer('bring-posten', 'NOTIFICATION_SENT', 'Notification sent')).toEqual(gap);
    expect(answer('bring-posten', 'SYNTHETIC_CODE', 'Synthetic code')).toEqual(unknown);
    // The wording is the scraper's own, so a copy without the code is not read by it.
    expect(answer('bring-posten', null, 'Delivered')).toEqual(unknown);
  });

  it("answers C chez vous by its step's wording, and leaves an unknown step open", () => {
    expect(answer('c-chez-vous', null, 'Commande enregistrée')).toEqual(mapped('registered'));
    expect(answer('c-chez-vous', null, 'Commande en route vers la plateforme régionale')).toEqual(mapped('in_transit'));
    expect(answer('c-chez-vous', null, 'Commande disponible au point retrait')).toEqual(mapped('ready_for_pickup'));
    expect(answer('c-chez-vous', null, 'Commande retirée au point retrait')).toEqual(mapped('delivered'));
    expect(answer('c-chez-vous', null, 'Commande livrée')).toEqual(mapped('delivered'));
    expect(answer('c-chez-vous', null, 'Suivi C Chez Vous')).toEqual(unknown);
  });

  it('answers Canpar by its code, and a copy without one by the wording Canpar gives a code', () => {
    expect(answer('canpar', 'WC', 'Out for Delivery-Almost There!')).toEqual(mapped('out_for_delivery'));
    expect(answer('canpar', 'DRP', 'Synthetic scan')).toEqual(mapped('ready_for_pickup'));
    expect(answer('canpar', 'NH', 'Consignee Not Home')).toEqual(mapped('failed_attempt'));
    expect(answer('canpar', null, 'Picked Up and On the Move!')).toEqual(mapped('accepted'));
    expect(answer('canpar', null, 'Your Package was Delivered with no Signature Required')).toEqual(mapped('delivered'));
    expect(answer('canpar', 'ZZZ', 'Our Package was Delivered')).toEqual(unknown);
    expect(answer('canpar', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers Colisweb by its step's wording, and leaves the wording two steps share out on purpose", () => {
    expect(answer('colisweb', null, 'Livraison effectuée')).toEqual(mapped('delivered'));
    expect(answer('colisweb', null, 'Livraison annulée')).toEqual(mapped('returned'));
    expect(answer('colisweb', null, 'Colis pris en charge')).toEqual(mapped('in_transit'));
    expect(answer('colisweb', null, 'Livraison en cours')).toEqual(mapped('out_for_delivery'));
    expect(answer('colisweb', null, 'Livraison confirmée')).toEqual(mapped('registered'));
    expect(answer('colisweb', null, 'Incident de livraison')).toEqual(gap);
    expect(answer('colisweb', null, 'Mise à jour Colisweb')).toEqual(unknown);
  });

  it("answers Dachser by the English wording its rules give a scan, and a copy of Dachser's own wording by those rules", () => {
    expect(answer('dachser', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('dachser', null, 'Shipment exception')).toEqual(mapped('exception'));
    expect(answer('dachser', null, 'Delivery attempt was unsuccessful')).toEqual(mapped('failed_attempt'));
    expect(answer('dachser', null, 'Delivery appointment updated')).toEqual(mapped('in_transit'));
    expect(answer('dachser', null, 'Shipment accepted by Dachser')).toEqual(mapped('accepted'));
    expect(answer('dachser', null, 'Entregado')).toEqual(mapped('delivered'));
    expect(answer('dachser', null, 'No entregado, destinatario ausente')).toEqual(mapped('failed_attempt'));
    expect(answer('dachser', null, 'Nueva fecha de entrega')).toEqual(mapped('in_transit'));
    // The neutral update replaced wording no rule matched, which the stored scan does not keep.
    expect(answer('dachser', null, 'Dachser tracking update')).toEqual(unknown);
    expect(answer('dachser', null, 'Synthetic scan')).toEqual(unknown);
  });

  it('answers DHL eCommerce Iberia by its code, and a depot scan by its wording before the town', () => {
    expect(answer('dhl-ecommerce-es', 'DOC', 'Shipment data received')).toEqual(mapped('registered'));
    expect(answer('dhl-ecommerce-es', 'IS', 'Delivered to DHL ServicePoint, ready for collection by the recipient')).toEqual(mapped('ready_for_pickup'));
    expect(answer('dhl-ecommerce-es', 'PC', 'Delivered, POD pending')).toEqual(mapped('delivered'));
    expect(answer('dhl-ecommerce-es', 'NH', 'The delivery could not be made due to consignee absent')).toEqual(mapped('failed_attempt'));
    expect(answer('dhl-ecommerce-es', 'ZZZ', 'Picked up Example Town')).toEqual(mapped('accepted'));
    expect(answer('dhl-ecommerce-es', 'ZZZ', 'Arrived at Example Town')).toEqual(mapped('in_transit'));
    expect(answer('dhl-ecommerce-es', 'ZZZ', 'Synthetic depot scan')).toEqual(mapped('in_transit'));
    expect(answer('dhl-ecommerce-es', null, 'Tránsito en Example Town')).toEqual(mapped('in_transit'));
    expect(answer('dhl-ecommerce-es', null, 'Delivered')).toEqual(unknown);
    expect(answer('dhl-ecommerce-es', 'XX', 'Arrived at Example Town')).toEqual(unknown);
  });

  it('answers DHL eCommerce UK by its sentence without the number, with either apostrophe', () => {
    // The sender's parcel waiting for DHL's collection, not a recipient's at a ServicePoint.
    expect(answer('dhl-ecommerce-uk', null, 'Awaiting collection')).toEqual(mapped('registered'));
    expect(answer('dhl-ecommerce-uk', null, 'Your shipment has been collected')).toEqual(mapped('accepted'));
    expect(answer('dhl-ecommerce-uk', null, 'Your shipment is out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dhl-ecommerce-uk', null, 'Collected')).toEqual(mapped('delivered'));
    expect(answer('dhl-ecommerce-uk', null, 'Delivery Attempted')).toEqual(mapped('failed_attempt'));
    expect(answer('dhl-ecommerce-uk', null, 'We’re sorry but your shipment was refused on delivery. Please contact your sender for further information'))
      .toEqual(mapped('exception'));
    expect(answer('dhl-ecommerce-uk', null, 'Synthetic scan wording')).toEqual(unknown);
  });

  it("answers a provider's copy of a DHL eCommerce UK sentence that still names the shipment", () => {
    expect(answer('dhl-ecommerce-uk', null, 'Your shipment 48261593704815 is out for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dhl-ecommerce-uk', null, 'Your shipment 948261593 has been collected')).toEqual(mapped('accepted'));
    expect(answer('dhl-ecommerce-uk', null, 'Your shipment 482615 is out for delivery')).toEqual(unknown);
  });

  it('answers DTDC by a status label kept as its wording, and leaves a delivery without its leg out on purpose', () => {
    expect(answer('dtdc', 'softdata_upload', 'Booked')).toEqual(mapped('registered'));
    expect(answer('dtdc', 'pickup_completed', 'Picked Up')).toEqual(mapped('accepted'));
    expect(answer('dtdc', 'outfordelivery', 'Out For Delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('dtdc', null, 'RTO Booked')).toEqual(mapped('exception'));
    expect(answer('dtdc', null, 'Delivered')).toEqual(gap);
    // A stored delivery was staged by its leg; the internal code does not tell the leg either.
    expect(answer('dtdc', 'delivered', 'Delivered')).toEqual(unknown);
    expect(answer('dtdc', 'in_transit', 'Synthetic scan wording')).toEqual(unknown);
  });

  it("answers EMS by the EMS Cooperative's exact labels", () => {
    expect(answer('ems', null, 'Posted')).toEqual(mapped('accepted'));
    expect(answer('ems', null, 'Held at destination import office')).toEqual(mapped('in_transit'));
    expect(answer('ems', null, 'Released from import customs')).toEqual(mapped('in_transit'));
    expect(answer('ems', null, 'Delivery attempted')).toEqual(mapped('failed_attempt'));
    expect(answer('ems', null, 'Export cancelled')).toEqual(mapped('exception'));
    expect(answer('ems', null, 'Delivered soon')).toEqual(unknown);
  });

  it("answers Delhivery by its wording, and leaves a delivery out on purpose, since the stored scan does not keep the return leg", () => {
    expect(answer('delhivery', null, 'Picked Up')).toEqual(mapped('accepted'));
    expect(answer('delhivery', null, 'IN_TRANSIT')).toEqual(mapped('in_transit'));
    expect(answer('delhivery', null, 'Dispatched')).toEqual(mapped('out_for_delivery'));
    expect(answer('delhivery', null, 'DELIVERED_SELLER')).toEqual(mapped('returned'));
    expect(answer('delhivery', null, 'RTO')).toEqual(mapped('returned'));
    expect(answer('delhivery', null, 'Canceled')).toEqual(mapped('exception'));
    expect(answer('delhivery', null, 'Delivered')).toEqual(gap);
    expect(answer('delhivery', null, 'PICKUP')).toEqual(gap);
    expect(answer('delhivery', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers Ekart by its prose or coded wording, and leaves a delivery out on purpose, since the stored scan does not keep the scans before it", () => {
    expect(answer('ekart', null, 'Shipment Created')).toEqual(mapped('registered'));
    expect(answer('ekart', 'PickupReceived', 'PickupReceived - Example Hub')).toEqual(mapped('accepted'));
    expect(answer('ekart', 'InscannedAtDH', 'InscannedAtDH - Example Hub')).toEqual(mapped('in_transit'));
    // A copy without the code reads the code from the wording.
    expect(answer('ekart', null, 'InscannedAtDH - Example Hub')).toEqual(mapped('in_transit'));
    expect(answer('ekart', null, 'Received at Example Hub')).toEqual(mapped('in_transit'));
    expect(answer('ekart', null, 'Out For Delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('ekart', 'undelivered_attempted', 'undelivered_attempted - Example Hub')).toEqual(mapped('failed_attempt'));
    expect(answer('ekart', 'ShipmentRtoConfirmed', 'ShipmentRtoConfirmed - Example Hub')).toEqual(mapped('exception'));
    expect(answer('ekart', null, 'Delivered')).toEqual(gap);
    expect(answer('ekart', null, 'Synthetic scan')).toEqual(unknown);
    expect(answer('ekart', 'SyntheticCode', 'SyntheticCode - Example Hub')).toEqual(unknown);
  });

  it("answers JD Logistics by its operation code, and a partner's label by its wording", () => {
    expect(answer('jd-logistics', 'COSH', 'Synthetic scan')).toEqual(mapped('registered'));
    expect(answer('jd-logistics', '3041', 'Picking Completed.')).toEqual(mapped('accepted'));
    expect(answer('jd-logistics', 'CCL', 'Synthetic scan')).toEqual(mapped('customs'));
    expect(answer('jd-logistics', 'DMLMLS', 'Synthetic scan')).toEqual(mapped('out_for_delivery'));
    expect(answer('jd-logistics', 'DLV', 'Synthetic scan')).toEqual(mapped('delivered'));
    expect(answer('jd-logistics', 'SRRF3P', 'Shipping Label Created')).toEqual(mapped('registered'));
    expect(answer('jd-logistics', null, 'Shipping Label Created')).toEqual(mapped('registered'));
    // Another code is left to the shared wording rules, and a copy without its code to review.
    expect(answer('jd-logistics', 'SRRF3P', 'Synthetic scan')).toEqual(unknown);
    expect(answer('jd-logistics', null, 'Picking Completed.')).toEqual(unknown);
  });

  it("answers Ciblex by the English wording its adapter stores, and a copy by Ciblex's French label", () => {
    expect(answer('ciblex', null, 'Shipment collected')).toEqual(mapped('accepted'));
    expect(answer('ciblex', null, 'Parcel processed at Ciblex facility')).toEqual(mapped('in_transit'));
    expect(answer('ciblex', null, 'Ready for pickup')).toEqual(mapped('ready_for_pickup'));
    expect(answer('ciblex', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('ciblex', null, 'Returned to sender')).toEqual(mapped('returned'));
    expect(answer('ciblex', null, 'Colis pris en charge')).toEqual(mapped('accepted'));
    expect(answer('ciblex', null, 'COLIS LIVRE')).toEqual(mapped('delivered'));
    expect(answer('ciblex', null, 'Disponible au relais')).toEqual(mapped('ready_for_pickup'));
    // A label the adapter does not read keeps Ciblex's words and stays open; older rows' neutral wording for one
    // and the service notice keep the stage before them.
    expect(answer('ciblex', null, 'Colis livré demain')).toEqual(unknown);
    for (const wording of ['Ciblex tracking update', 'Acheminement contractuel du colis en 48h00']) {
      expect(answer('ciblex', null, wording), wording).toMatchObject({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage it had/) });
    }
  });

  it("answers Asendia by its own codes, a partner's scan by its wording, and a scan without a code by either tracker's wording", () => {
    expect(answer('asendia', '1', 'Shipment Information Received')).toEqual(mapped('registered'));
    expect(answer('asendia', '2', 'Processed by Asendia USA')).toEqual(mapped('accepted'));
    expect(answer('asendia', 'ME3', 'Synthetic scan')).toEqual(mapped('in_transit'));
    expect(answer('asendia', 'IMPCUSTIN', 'In customs authorities')).toEqual(mapped('customs'));
    expect(answer('asendia', 'DELIVERY', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('asendia', 'B8', 'Customs released')).toEqual(mapped('in_transit'));
    expect(answer('asendia', 'MA', 'Pre-Shipment, USPS Awaiting Item')).toEqual(mapped('registered'));
    expect(answer('asendia', 'FP05', 'It’s happening, your parcel will be delivered today. Get ready!')).toEqual(mapped('out_for_delivery'));
    expect(answer('asendia', null, 'airline misroute – under investigation with airline')).toEqual(mapped('exception'));
    expect(answer('asendia', null, 'Your parcel is ready for pick up')).toEqual(mapped('ready_for_pickup'));
    expect(answer('asendia', null, 'Information received')).toEqual(mapped('registered'));
    expect(answer('asendia', null, 'Delivered')).toEqual(mapped('delivered'));
    // The global portal's phrases read DAI Post's round as a delivery.
    expect(answer('asendia', null, 'It’s happening, your parcel will be delivered today. Get ready!')).toEqual(gap);
    // A partner's code is read by its wording alone, and FullTrack's return and inquiry codes stay open.
    expect(answer('asendia', 'B1', 'Synthetic scan')).toEqual(unknown);
    expect(answer('asendia', 'RETSYNTHETIC', 'Delivered')).toEqual(unknown);
    expect(answer('asendia', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers CNE by its labels, and by its state code where no wording rule reads the label", () => {
    expect(answer('cne', '1', 'Parcel Infomation Received')).toEqual(mapped('registered'));
    expect(answer('cne', null, 'Picked Up by Courier')).toEqual(mapped('accepted'));
    expect(answer('cne', '1', 'Arrived at Transit Airport')).toEqual(mapped('in_transit'));
    expect(answer('cne', '1', 'The shipment is picked up by customs broker')).toEqual(mapped('customs'));
    expect(answer('cne', '1', 'On Board with Courier；Synthetic explanation')).toEqual(mapped('out_for_delivery'));
    expect(answer('cne', '9', 'Sorting failed []')).toEqual(mapped('exception'));
    expect(answer('cne', '8', "It was returned to customer's address by CNE")).toEqual(mapped('returned'));
    // A partner's acceptance once CNE codes the parcel as shipping, and wording no rule reads, take the code.
    expect(answer('cne', '1', 'Accepted at USPS Origin Facility')).toEqual(mapped('in_transit'));
    expect(answer('cne', '3', 'Synthetic scan')).toEqual(mapped('delivered'));
    expect(answer('cne', '5', 'Synthetic scan')).toEqual(mapped('customs'));
    // Wording only the shared rules read, and a code that establishes nothing, stay open.
    expect(answer('cne', null, 'Accepted at USPS Origin Facility')).toEqual(unknown);
    expect(answer('cne', '3', 'Delivered')).toEqual(unknown);
    expect(answer('cne', '4', 'Synthetic scan')).toEqual(unknown);
    expect(answer('cne', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers DHL eCommerce Poland by its history page's English and Polish wording", () => {
    expect(answer('dhl-ecommerce-pl', null, 'The shipment has been dropped off at depot by the sender.')).toEqual(mapped('accepted'));
    expect(answer('dhl-ecommerce-pl', null, 'Przesyłka dotarła do oddziału nadawczego DHL Parcel.')).toEqual(mapped('accepted'));
    expect(answer('dhl-ecommerce-pl', null, 'The shipment is handled in Sorting Center')).toEqual(mapped('in_transit'));
    expect(answer('dhl-ecommerce-pl', null, 'Przesyłka przekazana kurierowi do doręczenia')).toEqual(mapped('out_for_delivery'));
    expect(answer('dhl-ecommerce-pl', null, 'Delivered to customer.')).toEqual(mapped('delivered'));
    expect(answer('dhl-ecommerce-pl', null, 'Przesyłka doręczona do Odbiorcy.')).toEqual(mapped('delivered'));
    // The API's current status is no scan.
    expect(answer('dhl-ecommerce-pl', null, 'Parcel has been delivered')).toEqual(unknown);
    expect(answer('dhl-ecommerce-pl', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers GEODIS by its French sentences, and leaves a delivery still to come in transit", () => {
    expect(answer('geodis', null, "En préparation chez l'expéditeur")).toEqual(mapped('registered'));
    expect(answer('geodis', null, 'Envoi pris en charge')).toEqual(mapped('in_transit'));
    expect(answer('geodis', null, 'En cours de livraison')).toEqual(mapped('out_for_delivery'));
    expect(answer('geodis', null, 'Votre colis va être livré')).toEqual(mapped('in_transit'));
    expect(answer('geodis', null, 'Votre colis a été livré')).toEqual(mapped('delivered'));
    expect(answer('geodis', null, 'Colis disponible pour retrait')).toEqual(mapped('ready_for_pickup'));
    expect(answer('geodis', null, 'Destinataire absent')).toEqual(mapped('failed_attempt'));
    expect(answer('geodis', null, "Retour à l'expéditeur")).toEqual(mapped('returned'));
    expect(answer('geodis', null, 'Synthetic scan')).toEqual(unknown);
  });

  it("answers OnTrac by its event code, and leaves a copy without one open", () => {
    expect(answer('ontrac', 'EXRL', 'On its way to OnTrac')).toEqual(mapped('registered'));
    expect(answer('ontrac', 'ORIG', 'Origin Scan')).toEqual(mapped('in_transit'));
    expect(answer('ontrac', 'NFRP', 'Order has been transferred to another carrier')).toEqual(mapped('in_transit'));
    expect(answer('ontrac', 'OFDL', 'Out for Delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('ontrac', 'NDMI', 'Incomplete address. Please contact us')).toEqual(mapped('failed_attempt'));
    expect(answer('ontrac', 'DLVD', 'Package Delivered')).toEqual(mapped('delivered'));
    expect(answer('ontrac', 'ONHD', 'Details needed. Please contact us')).toEqual(mapped('exception'));
    expect(answer('ontrac', 'ZZZZ', 'Synthetic scan')).toEqual(unknown);
    expect(answer('ontrac', null, 'Package Delivered')).toEqual(unknown);
  });

  it("answers NZ Post by its EDIFACT code, and leaves a copy without one open", () => {
    expect(answer('nz-post', '997', 'Tracking number allocated to parcel')).toEqual(mapped('registered'));
    expect(answer('nz-post', '13', 'Collected from sender')).toEqual(mapped('accepted'));
    expect(answer('nz-post', '5019', 'Held for clearance')).toEqual(mapped('customs'));
    expect(answer('nz-post', '6028', 'Cleared for import')).toEqual(mapped('in_transit'));
    expect(answer('nz-post', '32', 'With courier for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('nz-post', '52', 'Delivery attempted - refer to card')).toEqual(mapped('failed_attempt'));
    expect(answer('nz-post', '22', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('nz-post', '9999', 'Synthetic scan')).toEqual(unknown);
    expect(answer('nz-post', null, 'Delivered')).toEqual(unknown);
  });

  it("answers Correos de Chile by its wording, with the portal's code where a stage needs it", () => {
    expect(answer('correos-chile', '001', 'ENVÍO ADMITIDO')).toEqual(mapped('accepted'));
    expect(answer('correos-chile', '003', 'ENVÍO EN PROCESO DE INTERNACIÓN AL PAÍS')).toEqual(mapped('customs'));
    expect(answer('correos-chile', '005', 'ENVIO EN REPARTO')).toEqual(mapped('out_for_delivery'));
    expect(answer('correos-chile', '006', 'ENVIO ENTREGADO')).toEqual(mapped('delivered'));
    expect(answer('correos-chile', null, 'RECIBIDO POR CORREOSCHILE')).toEqual(mapped('accepted'));
    expect(answer('correos-chile', null, 'ENVIO DESPACHADO AL PAIS DE DESTINO')).toEqual(mapped('in_transit'));
    expect(answer('correos-chile', null, 'ENVIO EN PROCESO DE INTERNACION')).toEqual(mapped('customs'));
    // A delivery without the portal's code stays open; the neutral update in place of free-form wording,
    // with any code or none, is a gap.
    expect(answer('correos-chile', null, 'ENVIO ENTREGADO')).toEqual(unknown);
    expect(answer('correos-chile', '001', 'ENVIO ENTREGADO')).toEqual(unknown);
    expect(answer('correos-chile', '006', 'Actualización del envío')).toEqual(gap);
    expect(answer('correos-chile', '12', 'Actualización del envío')).toEqual(gap);
    expect(answer('correos-chile', null, 'Actualización del envío')).toEqual(gap);
  });

  it('answers India Post by its event code and wording as the adapter read the row, and leaves a row no rule knows open', () => {
    expect(answer('india-post', 'ItemBooked', 'Item Booked')).toEqual(mapped('accepted'));
    expect(answer('india-post', 'CustomReceive', 'Item Presented to Customs')).toEqual(mapped('customs'));
    expect(answer('india-post', 'CustomReturn', 'Item Returned from Customs')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'ExportCustoms', 'Out of Export Customs')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'DeliveryAttempted', 'Delivery Attempted')).toEqual(mapped('failed_attempt'));
    expect(answer('india-post', 'ItemDelivered', 'Item Delivered')).toEqual(mapped('delivered'));
    expect(answer('india-post', 'ReturnToSender', 'Return To Sender')).toEqual(mapped('exception'));
    // The code stages a row its wording alone does not, and a spelled-out code reads as the code did.
    expect(answer('india-post', 'ItemReceived', 'Received')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'ItemTransfered', 'Transferred to Office of Exchange')).toEqual(mapped('in_transit'));
    // A flight keeps its own reading, whatever its wording.
    expect(answer('india-post', 'AircraftTakeOff', 'Aircraft Departure')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'AircraftTakeOff', 'Flight ZZ0102 departed: Frankfurt Airport (FRA) → CDG')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'MailArrived', 'Flight ZZ0102 arrived: FRA → Paris Charles de Gaulle Airport (CDG)')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'BagUnloaded', 'Bag unloaded at destination Airport')).toEqual(mapped('in_transit'));
    expect(answer('india-post', 'ItemTransfered', 'Transfer to OOE (Otb)')).toEqual(mapped('in_transit'));
    // The adapter keeps such a row in transit; the map leaves it open.
    expect(answer('india-post', 'SyntheticEvent', 'Synthetic Event')).toEqual(unknown);
    expect(answer('india-post', null, 'Synthetic scan')).toEqual(unknown);
  });

  it('answers Ukrposhta by its code, and the way back to the sender as the return under way, its delivery as returned', () => {
    expect(answer('ukrposhta', '10100', 'Registered')).toEqual(mapped('accepted'));
    expect(answer('ukrposhta', '89000', 'Item presented to customs')).toEqual(mapped('customs'));
    expect(answer('ukrposhta', '21700', 'Return: Arrived to the Branch')).toEqual(mapped('exception'));
    expect(answer('ukrposhta', '31200', "Returned to Sender (Due to Recipient's Refusal)")).toEqual(mapped('exception'));
    expect(answer('ukrposhta', '48000', 'Final delivery')).toEqual(mapped('delivered'));
    expect(answer('ukrposhta', '41000', 'Return: Delivered to Sender')).toEqual(mapped('returned'));
    expect(answer('ukrposhta', '41000', 'Повернення. Вручено відправнику')).toEqual(mapped('returned'));
    // A code the table does not know stays open, and so does wording without a code, which neither source sends.
    expect(answer('ukrposhta', '99999', 'Final delivery')).toEqual(unknown);
    expect(answer('ukrposhta', null, 'Final delivery')).toEqual(unknown);
  });

  it('answers Heppner by the English wording it stores, and leaves its neutral update open', () => {
    expect(answer('heppner', 'LIV_SYN', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('heppner', 'SOL_REI', 'Returned to sender')).toEqual(mapped('returned'));
    expect(answer('heppner', 'PCH_SYN', 'Shipment collected')).toEqual(mapped('accepted'));
    expect(answer('heppner', null, 'Delivery instructions required')).toEqual(mapped('exception'));
    expect(answer('heppner', 'SYN_SYN', 'Heppner tracking update')).toEqual(unknown);
  });

  it("answers Hongkong Post by its own wordings, and leaves the shared rules' readings open", () => {
    expect(answer('hongkong-post', null, 'Posted')).toEqual(mapped('accepted'));
    expect(answer('hongkong-post', null, 'Held by customs.')).toEqual(mapped('customs'));
    expect(answer('hongkong-post', null, 'Delivery incomplete')).toEqual(mapped('failed_attempt'));
    expect(answer('hongkong-post', null, 'Item out for delivery')).toEqual(unknown);
  });

  it("answers LBC by its app's code, or a web scan's wording, in any case", () => {
    expect(answer('lbc-express', '8000', 'Synthetic wording')).toEqual(mapped('accepted'));
    expect(answer('lbc-express', '5', 'Released to authorized representative')).toEqual(mapped('delivered'));
    expect(answer('lbc-express', '0', 'Shipment has been received at Example Hub.')).toEqual(mapped('in_transit'));
    expect(answer('lbc-express', null, 'Please expect delivery within the day.')).toEqual(mapped('out_for_delivery'));
    expect(answer('lbc-express', null, 'Picked up by LBC')).toEqual(mapped('accepted'));
    expect(answer('lbc-express', null, 'Delivery update')).toEqual(unknown);
    expect(answer('lbc-express', '99999', 'Delivered')).toEqual(unknown);
  });

  it('does not know a scan without wording', () => {
    expect(answer('dpd', 'DLO', '   ')).toEqual(unknown);
  });
});

describe("universal providers' answers", () => {
  const TIME = '2026-01-01T12:00:00Z';

  it('answer by the wording rules the providers apply, as the app files their scans under unknown', () => {
    expect(answer('unknown', null, 'Processed at EXAMPLE CITY - FRANCE')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Shipment information received')).toEqual(mapped('registered'));
    // USPS's scan before its acceptance, and CTT's acceptance, as a provider relays them.
    expect(answer('unknown', null, 'Shipment Received, Package Acceptance Pending, ZIP Code 10001')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'Aceite. O envio foi aceite. O processo de envio foi iniciado.')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'Clearance processing complete at EXAMPLE GATEWAY - USA')).toEqual(mapped('in_transit'));
    // China Post's hand-over to the carrier that flies the item abroad, in Chinese and in 17TRACK's English, and iMile's
    // flight booked with its planned clocks, which the providers leave out as iMile's own adapter does.
    expect(answer('unknown', null, '送交承运商')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Delivery to carrier')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Flight Schedule ETD【<>】<2026-01-10 08:00:00>, ETA【<AMS>】<2026-01-11 06:00:00>.')).toEqual(gap);
    expect(answer('unknown', null, "  Colis en préparation chez l'expéditeur ")).toEqual(mapped('registered'));
    expect(answer('unknown', null, 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('unknown', null, 'Item prepared for pick-up at the post office.')).toEqual(mapped('ready_for_pickup'));
    expect(answer('unknown', null, 'DEPOSITADO PELO CLIENTE/EXPEDIDOR')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'ENCOMENDA RECOLHIDA')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'ENTRADA EM ARMAZÉM')).toEqual(mapped('in_transit'));
    // DPD Portugal's in Ship24's English: its depot scan, and its message to the recipient about the delivery, no scan.
    expect(answer('unknown', null, 'WAREHOUSE READING')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'INTERACTIVE DELIVERY INFORMATION')).toEqual(gap);
    for (const wording of ['RETURNS', 'Exceptional Parcel Returned', 'Common pracel status', 'Udostępnienie EPO']) {
      expect(answer('unknown', null, wording), wording).toEqual(gap);
    }
    // La Poste's import moving on abroad, and XDP's first record, as a provider relays them.
    expect(answer('unknown', null, 'Your shipment continues its journey to its destination country.')).toEqual(mapped('in_transit'));
    // Its parcel and Chronopost's entering the destination country, in French.
    expect(answer('unknown', null, 'Colis entré dans le pays de destination')).toEqual(mapped('in_transit'));
    expect(classifyWording('Colis entré dans le pays de destination', 'pending')).toEqual({ stage: 'in_transit', source: 'wording:language' });
    expect(answer('unknown', null, 'CREATE')).toEqual(mapped('registered'));
    expect(answer('unknown', null, 'Die Sendung ist im Zielland/Zielgebiet eingetroffen')).toEqual(mapped('in_transit'));
    // Wording the carriers' own maps now read.
    expect(answer('bpost', null, 'Your parcel was delivered at one of your neighbours. You can find all delivery details in your mailbox.'))
      .toEqual(mapped('delivered'));
    expect(answer('yanwen', null, 'Departure Scan')).toEqual(mapped('in_transit'));
    expect(answer('postnord', 'OTHER', 'A letter notification has been sent to the recipient.'))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringContaining('keeps the stage of the scan before it') });
    expect(answer('unknown', null, 'Item prepared for pick-up')).not.toEqual(mapped('ready_for_pickup'));
    expect(answer('unknown', null, 'Delivery not successful due to locker not available. The shipment will be delivered on the next business day.'))
      .toEqual(mapped('failed_attempt'));
    // Wording no rule reads, and a delivery still to come, stay open as gaps.
    expect(answer('unknown', null, 'Estado interno 99')).toEqual(unknown);
    expect(answer('unknown', null, 'Will be delivered tomorrow')).toEqual(unknown);
    expect(answer('unknown', null, '   ')).toEqual(unknown);
    // Chronopost's notice to the recipient, relayed as it is, is no scan.
    expect(answer('unknown', null, 'Destinataire informé par SMS ou mail')).toEqual(gap);
    expect(answer('unknown', 'SM', 'Destinataire informé par SMS ou mail')).toEqual(unknown);
    expect(answer('unknown', null, 'Destinataire informé par SMS ou mail. Type du message : Retard Média utilisé : E-mail')).toEqual(gap);
    // Nor is a bare delivery estimate, or a note that the recipient's details changed.
    expect(answer('unknown', null, 'Estimated delivery')).toEqual(gap);
    expect(answer('unknown', null, 'Recipient information updated')).toEqual(gap);
    expect(answer('unknown', null, 'Delivery request received')).toEqual(gap);
    expect(answer('unknown', null, 'INFORMATION. PARCEL RECORDED SUCCESSFULLY')).toEqual(mapped('registered'));
    // Posti's notification tool, as providers relay it beside Posti's scans.
    expect(answer('unknown', null, 'We have not received the recipient’s phone number')).toEqual(gap);
    expect(answer('unknown', null, 'We sent the recipient a letter about the item')).toEqual(gap);
  });

  it("answer by the providers' own reading, not the generic classifier's keyword rules", () => {
    // Posti's repeated handling scan, which the providers read before the shared rules.
    expect(classifyWording('The item has been registered').stage).toBe('registered');
    expect(answer('unknown', null, 'The item has been registered')).toEqual(mapped('in_transit'));
    // The providers leave a bare "Returned" unread, so the sync stores it unstaged.
    expect(classifyWording('Returned').source).toBe('wording:returned');
    expect(answer('unknown', null, 'Returned')).toEqual(unknown);
  });

  it('let a 17TRACK sub-status outrank the wording where the sync does', () => {
    expect(answer('unknown', 'Exception_Cancel', 'Estado interno 99')).toEqual(mapped('exception'));
    expect(answer('unknown', 'Exception_Returned', 'Delivered')).toEqual(mapped('returned'));
    // A station asking the sender to collect the parcel: the return isn't over.
    expect(answer('unknown', 'Exception_Returned', '您的快件已到达[示例驿站]，请您及时取件')).toEqual(mapped('exception'));
    expect(answer('unknown', 'InfoReceived', 'Shipping label created')).toEqual(mapped('registered'));
    expect(answer('unknown', 'InTransit_PickedUp', 'Processed at EXAMPLE HUB')).toEqual(mapped('accepted'));
    // Generic transit yields to any reading of the wording, and a delivery code
    // to wording that does not read as delivered.
    expect(answer('unknown', 'InTransit_Other', 'Arrived at customs')).toEqual(mapped('customs'));
    expect(answer('unknown', 'InTransit_Other', 'Estado interno 99')).toEqual(mapped('in_transit'));
    expect(answer('unknown', 'Delivered_Other', 'Not delivered')).toEqual(mapped('failed_attempt'));
    expect(answer('unknown', 'Delivered_Other', 'Estado interno 99')).toEqual(unknown);
    // Nor does the round's code outrank wording that reads as delivered.
    expect(answer('unknown', 'OutForDelivery_Other', 'Delivered')).toEqual(mapped('delivered'));
    expect(answer('unknown', 'OutForDelivery_Other', 'Estado interno 99')).toEqual(mapped('out_for_delivery'));
    // Any other code, such as a UPU event code the provider does not map, leaves it to the wording.
    expect(answer('unknown', 'EMZ', 'Processed at EXAMPLE HUB')).toEqual(mapped('in_transit'));
    expect(answer('unknown', 'NotFound_Other', 'Estado interno 99')).toEqual(unknown);
  });

  it('give every scan the sync would review the stage the sync stored', () => {
    const wordings = ['Processed at EXAMPLE CITY - FRANCE', 'Shipment information received', 'Arrived at customs',
      'Released from import customs', 'Not delivered', 'Delivered', 'The item has been registered', 'Returned',
      'Will be delivered tomorrow', 'Estado interno 99', 'Parcel on hold at recipient’s request', 'Shipping label created'];
    const codes = [undefined, 'InfoReceived', 'InTransit_Other', 'InTransit_PickedUp', 'OutForDelivery_Other', 'Delivered_Other',
      'Exception_Cancel', 'Exception_Returned', 'NotFound_Other'];
    const scans: CarrierEvent[] = [];
    for (const description of wordings) {
      scans.push(event(TIME, description)!);
      // 17TRACK's own stage label, absent or one the providers do not map, decides whether the scan is reviewed.
      for (const code of codes) for (const stage of [null, 'Synthetic']) {
        scans.push(seventeenTrackEvent({ time_utc: TIME, description, stage, sub_status: code }, {})!);
      }
    }
    // The app reviews every scan whose stage did not come from a map.
    const reviewed = scans.filter(({ stage_source }) => stage_source !== 'carrier_map');
    expect(reviewed.filter(({ provider_code: code }) => code).length).toBeGreaterThan(50);
    for (const scan of reviewed) {
      expect(answer('unknown', scan.provider_code ?? null, scan.description!), JSON.stringify(scan))
        .toEqual(scan.stage === 'pending' ? unknown : mapped(scan.stage!));
    }
  });

  it('close the relayed wording the shared rules read, and keep the rest open', () => {
    expect(answer('unknown', null, 'order details received')).toEqual(mapped('registered'));
    expect(answer('unknown', null, 'shipment is out with courier for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('unknown', null, 'admitido.. el envío ha tenido admisión en origen.')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'i̇ptal edildi')).toEqual(mapped('exception'));
    // MailAmericas' hand-overs on the way to the last mile are no delivery, and its customs release moves the parcel on.
    for (const wording of ['Arrived at destination country. Delivered by Airline', 'Receiving destination mail. Delivered to Distributor',
      'Deliver to distributor', 'Destination customs. Released']) expect(answer('unknown', null, wording), wording).toEqual(mapped('in_transit'));
    // Apple Express's depot receipt as a provider relays it: the round is still to come.
    expect(answer('unknown', null, 'Parcel Received, Out for Delivery Soon')).toEqual(mapped('in_transit'));
    // So is Evri's depot, with either apostrophe.
    for (const wording of ["Your parcel is at the delivery depot and we'll let you know when it's out for delivery",
      'Your parcel is at the delivery depot and we’ll let you know when it’s out for delivery']) {
      expect(answer('unknown', null, wording), wording).toEqual(mapped('in_transit'));
    }
    // Postal Ninja's, Ship24's and other providers' relayed steps, read whole.
    for (const [wording, stage] of [['registered in the system', 'registered'], ['2) Example Center Your order has been received', 'in_transit'],
      ['USPS in possession of item, EXAMPLE, ST 00000', 'accepted'], ['inventory in a warehouse', 'in_transit'], ['hand over to airline', 'in_transit'],
      ['new delivery, flexible delivery arrangement', 'in_transit'], ['in lavorazione', 'in_transit'], ['uscita centro postale', 'in_transit'],
      ['Your order has been shipped from 2) Example Center', 'in_transit']] as const) expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
    for (const wording of ["in paack's distribution centre", 'girildi', 'order triggered by recipient: forward']) {
      expect(answer('unknown', null, wording), wording).toEqual(unknown);
    }
    expect(answer('unknown', null, 'Released')).toEqual(gap);
  });

  it("read An Post's relayed sentences as its trace codes stage them", () => {
    for (const [code, wording, stage] of [
      [35, 'We have received information about your incoming item from the sender', 'registered'],
      [15, 'Your item has been handed to An Post', 'accepted'],
      [48, 'We have your item and will process it for delivery', 'accepted'],
      [5, 'Your item is being sent internationally. We will aim to show tracking updates as they become available, or visit the local delivery provider website for updates.', 'in_transit'],
      [40, 'Your item arrived abroad. We will aim to show tracking information from the receiving post, but would recommend tracking the item further on their site', 'in_transit'],
      [73, 'Your item is being prepared for delivery', 'in_transit'],
      [70, 'Your item is now available for collection', 'ready_for_pickup'],
      [13, 'Your item was not collected within the specified timeframe. This item will now be returned to sender.', 'failed_attempt'],
    ] as const) {
      expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
      expect(answer('an-post', String(code), wording), wording).toEqual(mapped(stage));
    }
    // Only the whole sentence is An Post's.
    expect(answer('unknown', null, 'We have received information about your incoming item')).toEqual(unknown);
  });

  it("read InPost's logistics centre and hand-over for delivery as InPost's own map does when an aggregator relays them", () => {
    expect(answer('unknown', null, 'Accepted at the Logistics Centre')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Handed over for delivery')).toEqual(mapped('out_for_delivery'));
    expect(answer('inpost', null, 'Accepted at the Logistics Centre')).toEqual(mapped('in_transit'));
    // A hand-over to the airline or the recipient's side is still no round.
    expect(answer('unknown', null, 'Handed over to airline')).not.toEqual(mapped('out_for_delivery'));
  });

  it("read Quantium's receipt at the delivery branch as the last leg and Magyar Posta's posting in English as accepted", () => {
    expect(answer('unknown', null, 'Shipment received at delivery branch')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Shipment has been received from the sender')).toEqual(mapped('accepted'));
    expect(answer('takesend', null, 'Shipment received at delivery branch')).toEqual(mapped('in_transit'));
  });

  it("map UniUni's announced second and third attempts, GOFO's hub scans as Shouwu relays them and the other wordings the shared rules read", () => {
    expect(answer('uniuni', '231', 'Delivery attempted. We will try again in the next 24-48 hours')).toEqual(mapped('failed_attempt'));
    expect(answer('uniuni', '232', 'A second delivery was attempted. We will make a third attempt within the next 24-48 hours')).toEqual(mapped('failed_attempt'));
    expect(answer('jiayou', null, 'Your parcel has been presented to Canada Border for customs review')).toEqual(mapped('customs'));
    // UniUni's scan of a parcel on the wrong truck, copied without its code: no failed delivery.
    expect(answer('jiayou', null, 'Loading - Carrier dispatch error')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'DDE', 'Package damaged')).toEqual(mapped('exception'));
    for (const wording of ['Arrived at GOFO Regional Hub', 'Departed GOFO Regional Hub', 'Loaded on Vehicle', 'Customs cleared to the airport.',
      'Arrived Export Airport', 'The flight has arrived.']) {
      expect(answer('shouwu', null, wording)).toEqual(mapped('in_transit'));
    }
    for (const wording of ['The panel has been removed and is awaiting customs inspection.', 'customs clearance is in progress',
      'Inspection documents are being submitted', 'The customs clearance is in good condition']) {
      expect(answer('quick-fort', null, wording)).toEqual(mapped('customs'));
    }
    expect(answer('quick-fort', null, 'Clearance in the destination country has been completed')).toEqual(mapped('in_transit'));
    expect(answer('yanwen', null, 'Order data transmitted')).toEqual(mapped('registered'));
    // The delivery to the addressee reads with the leg before it, as Russian Post's other deliveries.
    expect(answer('russian-post', '2.1', 'Delivered to the addressee').kind).toBe('intentional_gap');
  });

  it("map HuaHan's USPS office steps with the office after them, Next Smart Ship's recorded scans, JS Express's next-round day, Shouwu's French parcel wordings and a relayed Custom Receive", () => {
    expect(answer('huahan', 'ND', 'Arrived at Post Office, EXAMPLE,TX,00000')).toEqual(mapped('in_transit'));
    expect(answer('huahan', null, 'Insufficient Address, EXAMPLE,TX,00000')).toEqual(mapped('failed_attempt'));
    expect(answer('huahan', 'UH', 'Return to Sender Processed, EXAMPLE,TX,00000')).toEqual(mapped('returned'));
    expect(answer('huahan', 'UH', 'A wording no rule reads')).toEqual({ kind: 'unknown' });
    expect(answer('next-smart-ship', null, 'Parcel received at Shenzhen Sorting Centre.')).toEqual(mapped('in_transit'));
    expect(answer('next-smart-ship', null, 'Order is shipped out.')).toEqual(mapped('accepted'));
    expect(answer('js-express', 'OIT', 'Scheduled to 2026-12-09 .').kind).toBe('intentional_gap');
    expect(answer('js-express', 'OIT', 'Scheduled to 2027-01-04').kind).toBe('intentional_gap');
    expect(answer('shouwu', null, '签收,FR, Votre colis est livré dans votre boite aux lettres.')).toEqual(mapped('delivered'));
    expect(answer('shouwu', null, 'FR, Votre Colissimo est en cours de traitement sur le site de tri local.')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'FR, Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.')).toEqual(mapped('out_for_delivery'));
    expect(answer('unknown', null, 'Custom Receive')).toEqual(mapped('customs'));
  });

  it("read Hongkong Post's electronic export clearance and processing for departure as its map does, not as customs", () => {
    expect(answer('unknown', null, 'Electronic customs cleared')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Process completed for departure (Electronic customs information submitted)')).toEqual(mapped('in_transit'));
  });

  it("read Posti's transport label with its reason and Chronopost's hold for instructions as their maps do", () => {
    expect(answer('unknown', null, 'The item is in transport,The item was picked up from the original location and is on its way to be sorted.')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'The item is in transport. The item was picked up from the original location and is on its way to be sorted.')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, "Colis en attente d’informations complémentaires de votre part. Merci de nous transmettre vos instructions de livraison afin de recevoir votre colis dans les meilleurs délais")).toEqual(mapped('exception'));
  });

  it("read iMile's scans relayed after its step label as iMile's map does, and a lone clearance as the release", () => {
    for (const [wording, stage] of [
      ['Delivery, Your order has been shipped from iMile Example DC Center.', 'in_transit'],
      ['Delivery, Your order has assigned delivery driver.', 'in_transit'],
      ['Delivery, Route not completed', 'in_transit'],
      ['Delivery, Traffic, strike, bad weather', 'failed_attempt'],
      ['Return Handling Process, Shipment received.', 'exception'],
      ['Return Handling Process, Example01 shipment return to Example RC', 'exception'],
      ['Cleared', 'in_transit'],
    ] as const) expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
  });

  it("read Bring's pre-advice and terminal registration and a cross-border line's receipt and data as their carriers do, and USPS's redelivery reminder as a notice", () => {
    expect(answer('unknown', null, 'The sender has let us know that a parcel is on its way.')).toEqual(mapped('registered'));
    expect(answer('unknown', null, 'The parcel has been registered with us.')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Package received for processing')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'Shipment Info Received by international carrier')).toEqual(mapped('registered'));
    // USPS's redelivery reminder is a notice that keeps the stage of the scan before it, wherever it is read.
    expect(answer('unknown', null, 'Reminder to Schedule Redelivery of your item')).toEqual(gap);
    expect(answer('usps', null, 'Reminder to Schedule Redelivery of your item')).toEqual(gap);
    expect(answer('usps', null, 'Redelivery Scheduled for Next Business Day')).toEqual(mapped('failed_attempt'));
  });

  it("read Česká pošta's English as its own map does when an aggregator relays it", () => {
    // Its whole-answer notices, the Czech number of an item from abroad and the courier's position beside an attempt are not relayed as steps.
    const relayed = ceskaPosta.entries.filter((entry) => entry.language === 'en' && !['-3', '-4', '-H', 'QB'].includes(entry.code));
    expect(relayed.length).toBeGreaterThan(10);
    for (const entry of relayed) {
      const expected = 'stage' in entry && entry.stage ? mapped(entry.stage) : expect.objectContaining({ kind: 'intentional_gap' });
      expect(answer('unknown', null, entry.wording), entry.wording).toEqual(expected);
      expect(answer('ceska-posta', entry.code, entry.wording), entry.wording).toEqual(expected);
    }
  });

  it("read a Chinese consolidator's codes, China Post's rows after an eight-digit office and the notices a provider relays between scans", () => {
    for (const [wording, stage] of [
      ['HEAD_WAIT_PICKUP', 'registered'], ['HEAD_PICKUP', 'accepted'], ['HEAD_SIGN', 'in_transit'], ['Center check weight', 'in_transit'],
      ['CENTER_DISPATCH', 'in_transit'], ['Center dispatch', 'in_transit'], ['LINE_RECEIVE_SUCCESS', 'in_transit'], ['CENTER_OUTBOUND_SUCCESS', 'in_transit'],
      ['Line delivery main line success', 'in_transit'], ['Operation center Weighing', 'in_transit'], ['清关开始', 'customs'], ['航班到达', 'in_transit'],
      ['MANIFESTED OR RECORDED', 'registered'], ['Etiqueta emitida', 'registered'], ['Der Spediteur hat die Versandinformationen erhalten.', 'registered'],
      ['Handed Off to a Local Delivery Partner', 'in_transit'], ['The item has been received for shipping', 'accepted'],
      ['EL ENVÍO ESTÁ PENDIENTE DE LLEGAR A DESTINO. EN CUANTO SE RECIBA, ACTUALIZAREMOS LA SITUACIÓN.', 'in_transit'],
      ['示例市 12345678, 中国邮政已收取邮件', 'accepted'], ['示例市 123456, 中国邮政已收取邮件', 'accepted'],
    ] as const) expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
    for (const wording of ['FUEL SURCHARGE', 'PAY_ONLINE', 'CENTER_CHARGE_CONFIRM_SUCCESS', 'LINE_ORDER_CONFIRM_SUCCESS', 'Parcel Manifested to carrier',
      'Consignee Notified', 'REPRINT LABEL', 'Delivery instructions are provided by the recipient', 'Change to new delivery date',
      'Next day delivery for the delivery date that has expired', 'Booked. Flight XX1234']) {
      expect(answer('unknown', null, wording), wording).toEqual(gap);
    }
    // A booking with more than a flight number after it stays open.
    expect(answer('unknown', null, 'Booked. Flight XX1234 to Example')).toEqual(unknown);
  });

  it("read a sender still preparing, USPS awaiting an item, a locker drop, Colissimo's import formalities and a line's found item as providers relay them", () => {
    for (const [wording, stage] of [
      ['Parcel is being prepared', 'registered'], ['Pre-Shipment, USPS Awaiting Item', 'registered'],
      ['Sender dropped off an item at Parcel Locker', 'accepted'], ['The import formalities are in progress for your shipment.', 'customs'],
      ['Missing item found——Urging the carrier to process the goods', 'in_transit'],
    ] as const) expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
  });

  it("close the aggregators' whole scans no shared rule reads, and nothing like them", () => {
    for (const [wording, stage] of [
      // Latvijas Pasts' export steps, ECMS's pre-alert and InPost's refusal at the door, as Ship24 and another provider relay them.
      ['Received at the logistics center', 'in_transit'], ['Item held at outward office of exchange', 'in_transit'], ['Sending the package', 'in_transit'],
      // The UPU's events in a provider's own words: the outward office holding the item, the inward office taking it in, and the item sent on.
      ['The shipment has been held at the exit exchange point', 'in_transit'], ['Entered the exchange point of the destination country', 'in_transit'], ['Sent to the delivery point', 'in_transit'],
      // China Post's dispatch from its outward office of exchange, as a provider relays it.
      ['Dispatch from outward office of exchange', 'in_transit'],
      // The inward office of exchange taking the item in and sending it on into Swiss Post's network, as a provider relays them.
      ['Item received at OE (OE)', 'in_transit'],
      ['Item has left OE for domestic Example (OE)', 'in_transit'], ['Item has left OE for domestic Example Office (OE)', 'in_transit'],
      // The UPU's posting in POST Luxembourg's words, as a provider relays it.
      ['Entry into the postal network', 'accepted'],
      // A post's notice of its mail to the office of exchange, either way round, a departure from a town, and YTO's security scan, as a provider relays them.
      ['Office of exchange pre-alert/posting', 'in_transit'], ['Pre-alert/posting at the office of exchange', 'in_transit'], ['Left the city', 'in_transit'],
      ['Example transfer center, security scanning, security check passed, security scanner (outbound Example security scanner)', 'in_transit'],
      ['Virtual Manifest has been received. 发货预报已收到，正在等待货物到达我们的始发站仓库', 'registered'], ['Virtual Manifest has been received', 'registered'],
      ['Acceptance refusal', 'failed_attempt'],
      // Lietuvos paštas' acceptance, a bare receipt the shared rules leave unread.
      ['Parcel received', 'accepted'],
      ['Warehouse receipt.', 'accepted'], ['Package received by warehouse', 'accepted'], ['Package received and scanned at warehouse', 'accepted'],
      // Cainiao's pickup and its consolidation warehouse's receipt and handling after it, as its partners' maps read them.
      ['Received by logistics company', 'accepted'], ['Received by warehouse', 'in_transit'], ['Processing at warehouse', 'in_transit'],
      ["We've got it", 'accepted'], ['Received at Evri', 'accepted'], ['Received by our network', 'accepted'], ['Checked in at origin hub', 'accepted'], ['Parcel received and processing', 'accepted'], ['Acceptance, Sent To Spain', 'accepted'],
      ['China Post has received the mail', 'accepted'], ['Envío recogido en origen', 'accepted'],
      // China Post's receipt without its first character, as a provider relays it for a Juxi Express parcel.
      ['国邮政已收取邮件', 'accepted'],
      ['First parcel scan along Poste Italiane’s logistic network', 'accepted'], ['RFID Confirmed Pickup', 'accepted'],
      ['示例处理中心已收寄【示例市】', 'accepted'],
      ['parcel handed', 'accepted'],
      // A forwarder's English copies of a Chinese post's scans, the place in brackets.
      ['Example Processing Center has received it [Example City]', 'accepted'],
      ['parcel leaves processing center [Example]', 'in_transit'], ['The shipment leaves the processing center [Example]', 'in_transit'],
      ['Airline received【Example】', 'in_transit'], ['Airline received', 'in_transit'],
      // The Chinese copy a provider sends beside its English "In transit / heading to the next stop", at the same second.
      ['前往下一站', 'in_transit'],
      // Helthjem sending a home delivery on to a pickup point, as Ship24 relays it.
      ['Pakken din behandles for sending til hentested.', 'in_transit'], ['Pakken sorteres på nytt før den sendes til et hentested.', 'in_transit'],
      // Poczta Polska's Polish rows, relayed without the code.
      ['Przesyłka w transporcie', 'in_transit'], ['Wysłanie przesyłki z Polski', 'in_transit'], ['Przyjęta w kraju przeznaczenia', 'in_transit'],
      // DPD Poland's courier collecting a parcel bound abroad, in a provider's English.
      ['Sending a package abroad', 'accepted'],
      // A cross-border line's pallet scan and customs release, as Ship24 relays them, Israel Post's release and its sort
      // afterwards in a provider's words, and a broker's hand-over to the delivering carrier.
      ['Pallet scan event at warehouse', 'in_transit'], ['Parcel has been cleared', 'in_transit'], ['Parcel cleared', 'in_transit'],
      ['Sorted to delivery point (after Customs)', 'in_transit'], ['Handover by Broker to Delivery Partner', 'in_transit'],
      // Correios' selection for inspection (PAR/08), relayed without its code.
      ['Objeto selecionado para fiscalização pela autoridade competente', 'customs'],
      ['Instruction data transmitted to DPD', 'registered'], ['Order confirmed.', 'registered'], ['Order received successfully', 'registered'],
      ['Package finished', 'registered'], ['Package is ready for shipping from the warehouse', 'registered'],
      ['Package ready for shipping from warehouse', 'registered'], ['Package shipped out from warehouse', 'in_transit'],
      ["Your package will be in good hands with Intelcom! Good news! We've received your shipment details, but the package is still with your merchant.", 'registered'],
      ['Your package will be in good hands with Dragonfly!', 'registered'],
      ["Intelcom has your package! Your merchant has handed us your package at our station. We'll make sure to keep you posted as it makes its way to you.", 'accepted'],
      ['Dragonfly has your package!', 'accepted'],
      ["Your package is being prepared for delivery! Hang tight! We're preparing your shipment from your local station.", 'in_transit'],
      ['On our way to you! Exciting update! Your package is currently en route and will be delivered today.', 'out_for_delivery'],
      ['Hooray! Your package is here', 'delivered'],
      ['Created. Parcel created by Example Shop at EXA', 'registered'], ['create. Shipment order created', 'registered'],
      ['Pre-Shipment Info Sent To Spain', 'registered'],
      ['The order has information pending customer confirmation.', 'registered'],
      ['The order has information pending customer confirmation., OTHER', 'registered'],
      // Ship24's copies carry the feed's category or original wording after the sentence.
      ['Order confirmed., OTHER', 'registered'], ['Warehouse receipt., 仓库收货', 'accepted'], ['仓库收货', 'accepted'],
      ['Export declaration in progress., OTHER', 'in_transit'], ['Flight delayed., OTHER', 'in_transit'],
      ['Flight delay. The flight scheduled for the 7th is expected to be delayed', 'in_transit'],
      ['Airline delay', 'in_transit'], ['Flight delay', 'in_transit'], ['Parcel shipped', 'in_transit'], ['Customer information manifested', 'registered'],
      ['Order has been placed successfully.', 'registered'], ['已成功下单', 'registered'], ['We have your parcel', 'accepted'],
      ['Pickup requested', 'registered'], ['Booked', 'registered'], ['Waiting for Parcel', 'registered'],
      ['Item inbound scanning', 'in_transit'], ['Item outbound scanning', 'in_transit'], ['Collected at Cargo Terminal', 'in_transit'],
      // A buying agent's warehouse steps, from the goods signed for to the flight.
      ['Package signed by warehouse', 'accepted'], ['Warehouse inbound complete', 'accepted'],
      ['Package has been examined and confirmed, waiting payment', 'accepted'], ['Payment success, pending outbound release', 'accepted'],
      ['Package has been released from warehouse, international tracking number: EX0000AB,', 'in_transit'], ['Cargo is on scheduled flight', 'in_transit'],
      ['Packing the operating point', 'registered'], ['Empacando el punto de operación', 'registered'],
      ['In FedEx possession - Package received after final location pickup has occurred. Scheduled for pickup next business day', 'accepted'],
      ['In FedEx possession — At FedEx location', 'accepted'],
      ['Shipment under processing at origin hub', 'in_transit'], ['Shipment despatched to transshipment hub', 'in_transit'],
      ['Shipment received at transshipment hub', 'in_transit'], ['Shipment despatched to overseas', 'in_transit'],
      ['Shipment received at delivery branch', 'in_transit'], ['Shipment received at Post Office', 'in_transit'],
      ['Goods leave the operation center', 'in_transit'], ['Package left the warehouse', 'in_transit'], ['Leave the warehouse', 'in_transit'],
      ['Package shipped from the warehouse', 'in_transit'],
      ["We're processing your parcel at our hub", 'in_transit'], ['Warehouse. Inbound warehouse', 'in_transit'], ['Warehouse. Warehouse hub scan', 'in_transit'],
      ['Warehouse. Delivery in last mile facilities', 'in_transit'], ['Warehouse. Ready to hand over to last-mile supplier', 'in_transit'],
      ['Hand Over To Last Mile', 'in_transit'], ['At destination country/region', 'in_transit'], ['Beladung', 'in_transit'],
      ['Entladung', 'in_transit'], ['Entrance to the terminal from the driver', 'in_transit'],
      ['Shipment Unloaded in Collection Terminal', 'in_transit'], ['Outboud from pickup terminal to the linehoul', 'in_transit'],
      ['Inbound from inehoul to terminal', 'in_transit'],
      ['Example warehouse, Example warehouse processing, order has been outbounded', 'in_transit'],
      ['Example warehouse, Example warehouse processing assembling operation', 'in_transit'],
      ['Received in Site-Example，the pick-up is Example', 'in_transit'], ['Exported', 'in_transit'], ['Plane has landed', 'in_transit'],
      ['Received by airline', 'in_transit'], ['WI – Intermediate warehouse. Container received', 'in_transit'],
      ['WI – Intermediate warehouse. Package received at Intermediate Warehouse', 'in_transit'],
      ['Delivery branch. Received at Distribution Branch', 'in_transit'], ['Receiving destination mail. Received by Distributor', 'in_transit'],
      ['Container reception', 'in_transit'],
      ['Internationaliy Package received at processing center', 'in_transit'], ['Leave the email processing center', 'in_transit'],
      ['Leave the Example City processing center', 'in_transit'],
      ['邮件到达处理中心【示例】', 'in_transit'], ['快件离开处理中心【示例】', 'in_transit'], ['航空公司接收【示例】', 'in_transit'],
      ['已交承运商运输【示例】', 'in_transit'], ['邮件已完成分拣，准备发出【示例】', 'in_transit'], ['出口海关/放行【示例】', 'in_transit'],
      ['启运【示例】', 'in_transit'], ['干线中转', 'in_transit'],
      ['邮件已乘机由Example City, Example Province飞往Sample City', 'in_transit'], ['您的邮件正途经Example City, Example Province', 'in_transit'],
      ['您的快件正途经【示例市】', 'in_transit'],
      // The same steps and China Post's others in the English its own map gives them, as 17TRACK relays them.
      ['Passing through', 'in_transit'], ['Left on a flight', 'in_transit'], ['Closed into an export dispatch', 'in_transit'],
      ['Left the border port', 'in_transit'], ['Held at the import office of exchange abroad', 'customs'],
      ['集荷', 'in_transit'], ['輸送中', 'in_transit'],
      ['KABUL EDİLDİ', 'accepted'], ['kabul edi̇ldi̇', 'accepted'], ['TRANSFER SÜRECİNDE', 'in_transit'], ['transfer süreci̇nde', 'in_transit'],
      ['Shipment being prepared by the postman', 'out_for_delivery'], ['Item in distribution phase', 'out_for_delivery'],
      ["Entrée dans l'agence", 'in_transit'],
      ['shipment data generated in NB system', 'registered'],
      ['Acceptance at destination, SAMPLEBURG DISTRIBUTION CENTER', 'in_transit'], ['ACCEPTANCE AT DESTINATION', 'in_transit'],
      ['邮件到达Sample City，准备发往【示例航空中心】', 'in_transit'],
      ['预计【01月02日】到达Example City，两地距离1000km，将在【01月02日上午】更新邮件状态，请您放心。', 'in_transit'],
      ['已出库,货物离开操作中心', 'in_transit'], ['已出库', 'in_transit'], ['货物离开操作中心', 'in_transit'],
      ['Delivery in progress, second attempt', 'out_for_delivery'],
      ['Site-ExampleScanned for delivery;the courier is Example', 'out_for_delivery'],
      ['交接成功-交出（派送员派送途中）', 'out_for_delivery'],
      ['Delivery branch. In the hands of the mailman', 'out_for_delivery'],
      ['FOR DELIVERY', 'out_for_delivery'],
      ['The shipment has left origin country', 'in_transit'], ['Shipment has been sent from origin country.', 'in_transit'], ['Package Received By IB', 'in_transit'], ['Przesyłka w oddziale FedEx.', 'in_transit'],
      ['Przesyłka wydana do doręczenia kurierowi FedEx.', 'out_for_delivery'],
      ['The shipment is handled by a return consolidator', 'exception'],
      ['Delivery. Your order has been shipped from the distribution center', 'in_transit'],
      // iMile's receipt at a centre in the destination country, and its dispatch from there.
      ['Example center Your order has been received', 'in_transit'], ['Received. Your order has been received', 'in_transit'],
      ['Your order has been shipped from Example center', 'in_transit'], ['Your order has been received', 'registered'],
      ['NUEVO REPARTO. Concertación entrega flexible', 'in_transit'], ['NUEVO REPARTO', 'in_transit'],
      ['Waiting for carrier to collect the order', 'registered'], ['Depositado en punto MRW', 'ready_for_pickup'], ['Pendiente de recoger', 'registered'],
      ['Dirección entrega incompleta', 'exception'],
      ['Order Submited', 'registered'], ['We have received the shipment from the sender', 'accepted'], ['Center Received', 'in_transit'],
      ['Origin port warehouse receive，Flight Schedule ETD MIA <2026-01-13 07:05:00>, ETA BOG <2026-01-13 09:50:00>', 'in_transit'],
      ['The flight has taken off', 'in_transit'], ['The flight has left', 'in_transit'],
      ['Center Parcel shipped to EXAMPLE.DS', 'in_transit'],
      ['EXAMPLE.DS Dispatch task assigned to DA', 'in_transit'], ['<Bad Address>', 'failed_attempt'],
      ['Cause of problem Rescheduled delivery', 'failed_attempt'], ['Cause of problem【Rescheduled delivery】', 'failed_attempt'],
      ['Contact Error need to return', 'exception'], ['Start returning，reason:[Contact Error]', 'exception'],
      ['EXA-DEVOLUCION.DS Order Closed', 'exception'],
      ['Shipment added to loading unit', 'in_transit'], ['Received at hub: in motherbag', 'in_transit'], ['Shipment received', 'in_transit'],
      ['The shipment has been prepared for further shipping in Example', 'in_transit'],
      ['The shipment was prepared for further shipping in Example (Example)', 'in_transit'],
      ['Notice card left indicating where and when to pick up item', 'failed_attempt'],
      ['Delivery has been made at the destination port', 'in_transit'], ['目的港已提货 Delivery has been made at the destination port', 'in_transit'],
      ['目的港已提货', 'in_transit'], ['The shipment was left at a drop-off location', 'delivered'], ['Order information has been sent to DPD.', 'registered'],
      ['Package received & scanned at warehouse', 'accepted'],
      // KTD's steps as a provider relays them.
      ["Package received and scanned at the carrier's local warehouse.", 'accepted'], ["Package leaves the carrier's local warehouse", 'in_transit'],
      ['Your item has left the East China warehouse', 'in_transit'], ['Export declaration completed', 'in_transit'], ['Take off', 'in_transit'],
      // Correos Express's way to the destination town, as Ship24 words it.
      ['En route to the destination location, Your shipment is now out for delivery to the destination facilities on one of our vehicles. You will receive it on the scheduled delivery date.', 'in_transit'],
      ['En route to the destination location', 'in_transit'],
      // 17FEIA's customs broker, as Ship24 relays it with 17FEIA's label or "OTHER".
      ['Broker picked up Shipment and delivered to warehouse., OTHER', 'customs'],
      ['Broker picked up Shipment and delivered to warehouse., 清关行提货到仓', 'customs'],
      // A customs agent's step, as a provider relays it after PostNL's pre-advice: the parcel waits for the agent.
      ['customs agent: ready for pickup', 'customs'], ['customs agent: item received in warehouse', 'customs'],
      ['Manifested - Out for Pickup', 'registered'], ['Manifested', 'registered'], ['Manifest Allocated', 'registered'],
      ['Awaiting your Vinted parcel', 'registered'], ['Expecting Your Parcel', 'registered'],
      ['Parcel received by Relay', 'accepted'], ['Received Your Parcel', 'accepted'], ['Collection Complete', 'delivered'],
      ['Export Scan', 'in_transit'],
      // SPX's fleet feed hubs, and BRT's branch arrival on a DPD parcel delivered in Italy, as a provider relays them.
      ['Your parcel has been received by pickup hub', 'in_transit'], ['Your parcel has been received by delivery hub', 'in_transit'],
      ['Your package is at its distribution center. We are getting it ready for delivery.', 'in_transit'],
      ['In filiale', 'in_transit'],
      // GEODIS Poland's history as a provider relays it under "Pekaes", misspellings included.
      ['Collected from a shipper', 'accepted'], ['Entrance to the terminal from the driver', 'in_transit'],
      ['Outboud from pickup terminal to the linehoul', 'in_transit'], ['Inbound from inehoul to terminal', 'in_transit'],
      ['Issued for delivery', 'out_for_delivery'],
      ['Received in warehouse', 'accepted'], ['Item deposited to local postal operator', 'in_transit'],
      ['Item handed over to subcontractor', 'in_transit'], ['Item announced', 'registered'], ['Item sent', 'in_transit'],
      ['Origin Post is Preparing Shipment', 'registered'], ['Item posted abroad', 'accepted'],
      ['Item forwarded to destination country', 'in_transit'], ['Has been given to local carrier', 'in_transit'],
      ['Internet Access', 'in_transit'], ['Item redirected', 'in_transit'],
      ['您的快件已由示例揽收完成', 'accepted'], ['您的快件已揽收完成。', 'accepted'], ['您的快件已拦截成功，正在退回寄件人', 'exception'],
      ['已与收件人约定新的派送时间（2026-11-05），待再次派送，快递员电话：0000', 'in_transit'],
      ['已预报货件.', 'registered'], ['货件已揽收.', 'accepted'], ['订单创建Order Created', 'registered'],
      ['【ATD】大船启航，船名航次：EXAMPLE VESSEL/001S', 'in_transit'],
      ['【口岸拆包】Deconsolidation has been done, waiting for despatch', 'in_transit'],
      ['【已推送澳洲服务商】Shipping Information Approved', 'in_transit'],
      ['En preparación', 'registered'],
      ['Recogido por el mensajero', 'accepted'], ['Paquete en el destino', 'in_transit'],
      ['Item received in destination country', 'in_transit'],
      ['Item posted / received from customer Customer centre: Example', 'accepted'],
      ['International item mailed in originating country', 'accepted'],
      ['Receive item from customer (Otb)', 'accepted'], ['Receive item from customer', 'accepted'],
      ['Receiving: Simplified pre-filled', 'accepted'],
      ['The shipment has been posted by the sender at the retail outlet', 'accepted'], ['Label correction applied', 'in_transit'],
      ['Domestic allocation has begun', 'in_transit'], ['Under domestic allocation', 'in_transit'],
      ['Delivery to local courier', 'in_transit'], ['UPLIFTED FROM TRANSSHIPMENT HUB', 'in_transit'],
      ['DHL eCommerce currently awaiting shipment and tracking will be updated when received', 'registered'],
      ['Tendered to delivery service provider, allow 1-3 days for updates for packages within the US', 'in_transit'],
      ['Shipment manifest received', 'registered'], ['Parcel received by Maersk', 'in_transit'], ['Package relabeled', 'in_transit'],
      ['Reception in the delegation', 'accepted'], ['OUT IN NATIONAL ROUTE', 'in_transit'],
      ['Item received at exchange office', 'in_transit'], ['The consignment was sent to the destination country.', 'in_transit'], ['Your delivery is in EXAMPLE TOWN, POST OFFICE', 'ready_for_pickup'],
      ['Delivery scheduled during the day.', 'out_for_delivery'], ['USPS in possession of the item, EXAMPLE, NY', 'accepted'],
      ['Order registered', 'registered'], ['Pickup scheduled for 01/02/2026', 'registered'],
      ['Pickup completed, No exceptions', 'accepted'], ['Furniture Received by Metro-<Warehouse>-Hub', 'in_transit'],
      ['Furniture Received by Metro-Example-Hub', 'in_transit'],
      ['The package is in the local warehouse. We will come back with details about the next steps', 'in_transit'],
      ['The package is in the local warehouse. We will come back with details about the delivery', 'in_transit'],
      ['The parcel has been delivered to the pick-up point. A courier will pick it up soon and take it to storage', 'accepted'],
      ['The package was delivered to the pickup point. A courier will pick it up soon and take it to the warehouse', 'accepted'],
      ['The parcel was handed over at the pickup point. A courier will collect it soon and take it to the warehouse.', 'accepted'],
      ['The parcel has been delivered to the pick-up point', 'ready_for_pickup'],
      ['Delivered at DHL ServicePoint', 'ready_for_pickup'], ['Delivered to DHL ServicePoint', 'ready_for_pickup'],
      ['SF Express has received your package, we sincerely protect your expectations, and will not let you down. If you have any questions, please contact courier Example at 10000000000.', 'accepted'],
      ['SF Express has received the package. We will do our best to protect your expectations and live up to the trust placed in us.', 'accepted'],
      ['The shipment has been received at the SEUR facilities of origin', 'accepted'],
      ['Parcel was dropped off at the locker', 'accepted'], ['Parcel was dropped off at the parcel shop', 'accepted'],
      ['The shipment item has been dropped off by sender.', 'accepted'], ['The shipment item has been dropped off by sender', 'accepted'],
      ['Vuelo retrasado', 'in_transit'], ['Datos del envío recibidos', 'registered'],
      ['Your parcel has been received by drop off point', 'accepted'], ['Parcel has entered confiscation process', 'exception'],
      ['Manifested but not collected email sent to Sample', 'registered'],
      // BH Pošta's own Bosnian, export then import, the dispatch naming the office that delivers the item.
      ['Prijem pošiljke od korisnika', 'accepted'], ['Ubacivanje pošiljke u vreću - Izvoz', 'in_transit'],
      ['Otprema pošiljke u inostranstvo (EDI poruka )', 'in_transit'], ['Otprema pošiljke u inostranstvo', 'in_transit'],
      ['Prispijeće pošiljke u izmjeničnu poštu - Uvoz', 'in_transit'], ['Prispijeće pošiljke u izmjenicnu poštu - Uvoz', 'in_transit'],
      ['Otprema paketa na carinu - Uvoz', 'customs'], ['Vraćanje pošiljke sa carine - Uvoz', 'in_transit'],
      ['Otprema pošiljke u uvozu prema: 00000 PRIMJER (Dostava-EMS)', 'in_transit'],
      ['Prispijeće pošiljke u dostavnu poštu - Uvoz', 'in_transit'],
      // Hermes taking the parcel over at a depot it names, the UPU's item held for its addressee, a destination carrier's
      // pre-alert of a parcel its sender still has, a request registered, and an ocean line's booking, terminal and warehouse.
      ['The shipment has been taken over by Hermes in Beispieldorf (Musterstadt) and is being prepared for further shipping.', 'accepted'],
      ['The item is being held, addressee being notified', 'ready_for_pickup'],
      ['Carrier prealert. At sender', 'registered'], ['At sender', 'registered'],
      ['The request has been registered. Prepare your order', 'registered'],
      ['Customer Booking Received', 'registered'], ['Shipment Entered into System', 'registered'],
      ['Shipment handover by sender', 'accepted'],
      ['Received at terminal', 'in_transit'], ['Shipment in warehouse - awaiting delivery appointment', 'in_transit'],
      ['International shipment release - Import', 'in_transit'], ['International shipment release - Export', 'in_transit'],
      ['Restricted item - Battery item', 'in_transit'], ['Cross-solution reroute', 'in_transit'],
      ['Scheduled. Your parcel has been scheduled for delivery', 'in_transit'], ['Forwarding to outlet', 'in_transit'],
      ['Item is nested to commercial bag', 'in_transit'],
      ['Package information is created in the system', 'registered'],
      ['Package Received with Origin Scan warehouse (Exampleton, ON)', 'accepted'],
      ['Package is received at a Straightship station (Exampleton, ON)', 'in_transit'],
      ['Received at Origin Warehouse', 'in_transit'],
      ['In viaggio', 'in_transit'], ['In viaggio verso il centro', 'in_transit'], ['Item has passed a checkpoint', 'in_transit'],
      ['Confirmation of preparation of the shipment received', 'registered'], ['Item deposited to local postal operator', 'in_transit'],
      ['Item posted', 'accepted'], ['Item in transfer - please wait', 'in_transit'],
      ['Item received at the export unit in the country of origin', 'in_transit'],
      ['Item received by the Brazilian Post', 'in_transit'], ["Need to inform recipient's CPF/CNPJ", 'customs'],
      ['Objeto postado', 'accepted'], ['Objeto postado após o horário limite da unidade', 'accepted'],
      ['Objeto em transferência - por favor aguarde', 'in_transit'], ['Seu produto já está com a Jadlog.', 'accepted'],
      ['Seu produto foi entregue em um ponto Jadlog.', 'accepted'], ['Seu produto foi coletado no ponto de apoio e já está com a Jadlog.', 'accepted'],
      ['Objeto recebido pelos Correios do Brasil', 'in_transit'], ['Necessidade de informar CPF/CNPJ do destinatário', 'customs'],
      ['Cambio disposizioni di consegna', 'in_transit'],
      // Poste Italiane's intake and delivery round in an aggregator's English.
      ['The shipment was taken care of at the post office', 'accepted'], ['The shipment is on delivery', 'out_for_delivery'],
      // Its own Italian as Ship24 relays it: the collection from the sender, then the departure.
      ["LA SPEDIZIONE E' STATA RITIRATA PRESSO IL MITTENTE", 'accepted'], ["LA SPEDIZIONE E' PARTITA", 'in_transit'],
      // Mail Boxes Etc. Italy's hub printing the travel document for the next leg, as a provider relays it, and an
      // airline's notice to the consignee that the freight arrived.
      ['STAMPATO DOCUMENTO DI VIAGGIO', 'in_transit'], ['Notified, qty: 2, weight: 35', 'in_transit'],
      ['Shipment expected, but not yet arrived or processed at PostNL', 'registered'],
      ['Parcel linked to packaging tool', 'in_transit'], ['Your parcel has crossed the border', 'in_transit'],
      ['Shipment received from sender', 'accepted'],
      // Posta Shqiptare's Albanian rows relayed with an empty English half, as its own map reads them.
      ['Objekti u pranua ne zyren e shkembimit /', 'in_transit'], ['Regjistrimi i informacionit doganor te objektit /', 'customs'],
    ] as const) expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
    // Each is matched whole: the same words in another scan, and the report's open wording, stay unread.
    for (const wording of ['Sending the package to the sender', 'Item held at outward office of exchange for inspection', 'Dispatch from outward office of exchange delayed', 'Virtual Manifest pending',
      'Parcel received by the recipient', 'Sent to the delivery point of another carrier',
      'Office of exchange pre-alert/posting cancelled', 'Left the city warehouse', 'Example transfer center, security scanning, security check failed',
      'Passing through Example City', 'Held at the import office of exchange abroad for inspection']) {
      expect(answer('unknown', null, wording), wording).toEqual(unknown);
    }
    for (const wording of ['Order received from retailer, awaiting stock', 'Warehouse receipt pending', 'Order confirmed., pending',
      'Przesyłka w oddziale', 'Przesyłka w oddziale FedEx czeka na odbiór', 'Your order has been shipped from the distribution center to the store',
      'Concertación entrega flexible', 'Waiting for carrier to collect the order from the warehouse', 'Depositado en punto MRW de origen',
      'Order Closed', 'Center', 'Dispatch task assigned', 'Received at origin warehouse pending', 'Confirmation of preparation', 'Expecting your parcel back', 'Parcel received by relay point',
      'Item posted at the counter', 'Item in transfer', 'Item received by the Brazilian Post at the counter', "Need to inform recipient's address",
      'Ready for delivery', 'Shipment received from retailer', 'Received at hub: in', 'Shipment despatched to transshipment hub of Example',
      'Delivery has been made at the destination port of Example', '目的港已提货待清关', 'Received by our network partner in Example', 'Checked in at origin hub of Example', 'Parcel shipped to Example', 'The shipment was left at a drop-off location for the courier', 'Order information has been sent',
      'Received. Your order has been received by the store', 'Package finished at the store',
      'Package is ready for shipping from the warehouse to the store', 'Package shipped from the warehouse to Example',
      'Package shipped out from warehouse to the store',
      'Package signed by warehouse staff for return', 'Payment success, pending refund', 'Delivery scheduled',
      'Package received at processing center', 'Processing center has received it', 'The shipment leaves the return processing center [Example]', '未出库', '已出库待取件', '未排航班', 'Pendiente de recoger en Example', 'Dirección entrega incompleta y teléfono', 'Leave the return processing center', 'Cause of problem',
      'Rescheduled delivery', 'Parcel handed to the recipient', 'Handed over to your neighbour', 'Pickup completed',
      'Order registered by the recipient', 'We will come back with details about the delivery', 'The package is in the local warehouse for collection',
      'Courier collection complete', 'Collection complete from sender',
      'Export scan pending', 'Awaiting export scan', 'Received in warehouse Example', 'Item deposited',
      'Parcel was dropped off at the locker by the courier', 'International shipment release pending', 'Package is received at a station',
      "Package received at the carrier's local warehouse for return", 'Take off the label', 'Export declaration completed for the return',
      // A store receipt that is a drop-off or a collection, and a retailer's order sent to its store.
      'Received at Example Store', 'Your order has been shipped from Example center to the store',
      'The shipment was taken care of at the post office by the sender', 'The shipment is on delivery hold',
      'Parcel has been cleared for return', 'Parcel cleared for return', 'Pallet scan event at warehouse for return', 'Wysłanie przesyłki z Polski wstrzymane',
      'Przyjęta w kraju przeznaczenia do zwrotu', 'Not at sender', 'Carrier prealert. Received', 'Received at terminal for return',
      'The shipment has been taken over by Hermes in Musterstadt',
      'Shipment in warehouse - awaiting delivery appointment confirmation from the recipient']) {
      expect(answer('unknown', null, wording), wording).toEqual(unknown);
    }
  });

  it("close relayed copies of Nova Poshta's, TNT Italy's, the US Postal Service's, BRT's, nox's, Vinted Go's, MeiHoo Pegasus's, PostNL's, UPS's, ePost Global's, Hermes's, DPD Poland's and a forwarder's scans as their carriers read them", () => {
    for (const [wording, stage] of [['Registered and being prepared', 'registered'], ['Left the branch 12', 'in_transit'],
      ['Collo von der nox Niederlassung weiterverladen. Sendung weiterverladen', 'in_transit'],
      ['Collo is reloaded by the nox branch. Consignment reloaded', 'in_transit'],
      ["La spedizione e' regolarmente partita", 'in_transit'], ['Spedizione affidata a una FedEx Location in attesa di ritiro del corriere', 'accepted'],
      ['Tendered to International Gateway.', 'in_transit'], ['Attempted but unfinished drop off at locker', 'registered'],
      ['Received by partner carrier', 'in_transit'], ['Operation center is processing package information', 'registered'],
      ['Preparing to leave Hong Kong operation center', 'in_transit'], ['The item is ready for shipment', 'registered'],
      ['Consignment received at the PostNL Acceptance Centre', 'accepted'], ['Pre-alerted shipment enriched by PostNL management', 'registered'],
      ['As requested, the UPS My Choice® delivery change was completed.', 'in_transit'], ['The address was changed as the receiver requested.', 'in_transit'],
      ["The company or receiver name is incorrect. This will delay delivery. We're attempting to update this information.", 'exception'],
      ['Shipment in Transit to the ePost Global Processing Center', 'registered'],
      ['The package was dropped off by the sender at the PaketShop Beispielkiosk, Musterstraße 1, 00000 Musterstadt.', 'accepted'],
      ['Acceptance of the package at the delivery branch abroad', 'in_transit'], ['Acceptance of the package at the Pickup point', 'ready_for_pickup'],
      ["Package received & scanned at carrier's domestic warehouse.", 'accepted'], ['THE GOODS ARRIVE AT THE RECEIVING POINT', 'accepted'],
      ['TURMOIL', 'exception']] as const) {
      expect(answer('unknown', null, wording), wording).toEqual(mapped(stage));
    }
    expect(answer('unknown', null, 'Left the branch office of the recipient')).toEqual(unknown);
  });

  it("read Pitney Bowes's Global Shipping Program steps and Interpost's as Pitney Bowes's own map reads them", () => {
    expect(answer('unknown', null, 'Tracking details uploaded')).toEqual(mapped('registered'));
    for (const wording of ['First Dimension Event', 'Second Dimension Event', 'Processing at Shipping Center', 'Parcel Documentation and Labeling',
      'Container Assignment', 'Container Closed', 'Shipped from Global Shipping Center to Destination', 'Ready to ship. FML label requested',
      'Interpost handed item over to postal company']) {
      expect(answer('unknown', null, wording), wording).toEqual(mapped('in_transit'));
    }
  });

  it('leave out notices, detail lines, headings and scans whose wording cannot settle a step, each with its reason', () => {
    expect(universal.gaps.slice(0, 6).map((gap) => gap.wording)).toEqual(['destinataire informé par sms ou mail',
      'destinataire informé par sms ou mail. type du message : retard média utilisé : e-mail', 'estimated delivery',
      'recipient information updated', 'change of delivery address', 'last-mile delivery forecast']);
    expect(answer('unknown', null, 'EN DEMORA - EL ENVÍO HA SUFRIDO UN RETRASO PROVOCANDO UNA POSIBLE DEMORA EN LA ENTREGA.')).toEqual(gap);
    // CTT Express's customer service case for a new delivery date, as 17TRACK and another provider relay it.
    expect(answer('unknown', null, 'Cambio nueva fecha de entrega')).toEqual(gap);
    expect(answer('unknown', null, 'Last-mile delivery forecast')).toEqual(gap);
    // DPD UK's delay notice, which the shared rules read as transit for the carriers that rely on them.
    expect(answer('unknown', null, 'There has been a delay with your delivery')).toEqual(gap);
    // A forwarder's stock count, as a provider relays it after the flight.
    expect(answer('unknown', null, 'Stocktaking delay')).toEqual(gap);
    // Its ground handlers held up after the flight's arrival.
    expect(answer('unknown', null, 'Cargo handling delay')).toEqual(gap);
    // DPD's note that the proof of the row before it is available, and Paquetexpress's delay notice, which their own maps
    // leave without a stage, keep the stage the parcel already had, as does a bare registration: Paack's order data, or
    // its rescheduled delivery in its relayed vocabulary.
    for (const wording of ['POD available', 'Envío Demorado -', 'Envío Demorado', 'Shipment registered']) {
      expect(answer('unknown', null, normalizeStatusWording(wording)), wording).toEqual(gap);
      expect(universal.gapNote?.(null, normalizeStatusWording(wording)) ?? universal.gaps.find((entry) => entry.wording === normalizeStatusWording(wording))?.note, wording)
        .toMatch(/keeps the stage/);
    }
    // The same delay in the forwarder's Chinese; 17TRACK's transit code still stages it.
    expect(answer('unknown', null, '地勤理货延误')).toEqual(gap);
    expect(answer('unknown', 'InTransit_Other', '地勤理货延误')).toEqual(mapped('in_transit'));
    // An address change as a provider relays Huahan's; Huahan's own map stages it after the hand-off.
    expect(answer('unknown', null, 'Change of delivery address')).toEqual(gap);
    expect(answer('huahan', null, 'Change of delivery address')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Forecast of last-mile delivery by carrier')).toEqual(gap);
    // The same notice relayed with Cainiao's code, whatever its words.
    for (const wording of ['Last-mile delivery forecast', 'Carrier update']) expect(answer('unknown', 'LAST_MILE_ASN_NOTIFY', wording), wording).toEqual(gap);
    // Poste Italiane's acceptance as a provider relays it, without its verb.
    expect(answer('unknown', null, 'From one of our operators')).toEqual(gap);
    // The same fragment in Italian, as Ship24 relays it without the label before it.
    expect(answer('unknown', null, 'Da un nostro operatore')).toEqual(gap);
    // Its "in data", the end of a movement's sentence, as a provider relays it translated.
    expect(answer('unknown', null, 'On date')).toEqual(gap);
    // Colis Privé's notices as a provider relays them.
    expect(answer('unknown', null, 'Consignee notified: by email')).toEqual(gap);
    expect(answer('unknown', null, 'Your package will be delivered to another pickup point. You will be informed of the address and hours by email.')).toEqual(gap);
    // DPD Poland's messages to the recipient as a provider relays them.
    for (const wording of ['Email notification', 'SMS notification']) expect(answer('unknown', null, wording)).toEqual(gap);
    for (const wording of ['Shipment parameters updated', 'Tax ID. Form received', 'Keine weiteren Details erforderlich', 'Filiale / Agentur',
      'Benachrichtigt', 'Receiver notified', 'In progress', 'Delivery cannot be changed', 'PIOS notice', 'Update on your parcel', 'Carrier update', '110', '4500', 'Item received', 'Package received', 'Received.', 'Received', 'Shipped', 'Driver assigned',
      'Parcel is with the driver', 'Not received from retailer', 'Pickup document attached', 'Delivery branch. Rescheduling',
      'Parcel to be taken to a Yodel Store', 'The parcel has reached the ParcelShop', 'Barcode scanning', 'Packaged', 'Ready for dispatch', 'Prepared for dispatch',
      'Customer Documentation Cut-off', 'All Import Documents Received']) expect(answer('unknown', null, wording), wording).toEqual(gap);
    // Only the whole wording: a receipt that names its receiver, or a number with words, is not left out.
    for (const wording of ['Item received by Royal Mail']) expect(answer('unknown', null, wording), wording).toEqual(mapped('accepted'));
    // Royal Mail's sender drop-offs, relayed without their carrier.
    for (const wording of ['Sender advised item dropped off at parcel locker', 'Sender dropped off an item at Parcel Locker', 'Dropped off at Postbox']) expect(answer('unknown', null, wording), wording).toEqual(mapped('accepted'));
    for (const wording of ['4500 Example', 'Received at Example Store']) expect(answer('unknown', null, wording), wording).toEqual(unknown);
  });
});

describe('declared status maps', () => {
  const declared = Object.entries<CarrierStatusMap>(STATUS_MAPS);

  it("read the carriers' wordings Peek recorded unmapped", () => {
    for (const [carrier, wording, stage] of [
      ['yunexpress', "Picked up by Shipping Partner, Carrier's Awaiting Item", 'accepted'],
      ['dhlink', 'Parcel received by Transit Facility.', 'in_transit'],
      ['wanbexpress', 'Parcel received by Transit Facility.', 'in_transit'],
      ['wanbexpress', 'Processed at hub', 'in_transit'], ['wanbexpress', 'Shipment received', 'in_transit'],
      ['jcex', 'Cargo received,under urgent processing', 'in_transit'],
      ['speedpak', 'ITEM ARRIVED AT THE COLLECTION POINT WAITING FOR YOUR COLLECT', 'ready_for_pickup'],
      ['speedpak', 'NOT DELIVERED - TO KEEP DURING THE PRESCRIBED TERM BECAUSE THE ADDRESSEE IS NOT AT HOME LEFT MESSAGE IN THE LETTERBOX', 'failed_attempt'],
      ['shouwu', 'Arrived at the Port', 'in_transit'],
      ['dpd-de', 'Your parcel has been dropped off in the retrieval point', 'accepted'],
      ['spring-gds', 'Accepted at FedEx Processing Centre', 'accepted'],
      ['spring-gds', 'Shipment manifested for departure', 'in_transit'],
      ['spring-gds', 'Departed Site', 'in_transit'],
      ['unknown', '交寄郵件', 'accepted'], ['unknown', '到達出口互換局', 'in_transit'], ['unknown', '已出口－資料詳如右方', 'in_transit'],
      ['unknown', 'Data registered', 'registered'], ['unknown', 'Pickup failed: parcel not ready', 'registered'],
      ['yanwen', 'arrived at destination country', 'in_transit'],
      ['meso-global', 'item inbound in sorting center.', 'in_transit'], ['meso-global', 'item outbound in sorting center.', 'in_transit'],
      ['yunexpress', 'consignee not available at time of delivery - notified', 'failed_attempt'], ['yunexpress', 'item distributed', 'in_transit'],
      ['fsqh', 'votre colis est livré dans votre boite aux lettres.', 'delivered'],
      ['fsqh', 'votre colis est sur son site de distribution. nous le préparons pour le mettre en livraison.', 'out_for_delivery'],
      ['fsqh', 'votre colissimo est en cours de traitement sur le site de tri local.', 'in_transit'],
      ['fsqh', 'your package is being prepared by the sender and will be handed over to us soon', 'registered'],
      ['bpost', 'Not sorted, reason unknown', 'in_transit'],
      ['dhlink', 'Parcel departed from Local Facility.', 'in_transit'],
      // A return under way, weeks after a failed round, as the shared rules read one.
      ['dhlink', 'Package awaiting loading back to the sender', 'exception'],
      ['longmao-international', 'With courier for delivery', 'out_for_delivery'],
      ['qlgj', 'Package has been packed and shipped', 'in_transit'], ['qlgj', 'The shipment is in transit to DHL', 'in_transit'],
      // Huaya's flight rows name the booked or landing day by its number.
      ['huaya-express', '货物已安排航班，预计23号航班The goods have been arranged for shipment. The flight is scheduled for the 23rd.', 'in_transit'],
      ['huaya-express', '航班起飞，预计24号落地The flight has taken off and is expected to land on the 24th.', 'in_transit'],
      ['huaya-express', '查验已放行Check the items that have been released', 'customs'],
      ['huaya-express', 'The shipment is in transit to DHL.', 'in_transit'], ['wanbexpress', 'The shipment is in transit to DHL.', 'in_transit'],
      ['jiayou', 'Item has been presented to Canada Border Services Agency for customs review.', 'customs'],
      ['huaya-express', 'Accepted at USPS Facility', 'in_transit'], ['huaya-express', 'Departed USPS Facility', 'in_transit'],
      ['js-express', 'Parcel received by Destination Facility.', 'in_transit'], ['dpdex', 'Item distributed', 'in_transit'],
      ['takesend', 'Registered parcel data, parcel not dispatched yet', 'registered'], ['takesend', 'Custom clearance completed', 'in_transit'],
      ['freightways-global', 'RZDEL Item is for a rural address. Please allow an extra 24 hours for delivery', 'in_transit'],
      // A Chinese forwarder's rows a provider relays for a DHL parcel, two without their first character.
      ['unknown', '达收货点', 'accepted'], ['unknown', '物离开操作中心', 'in_transit'],
      ['unknown', '[Currently passing through the port]过港中', 'in_transit'],
      ['unknown', '[Inspection completed and released.]查验已放行，预计12月14号航班', 'in_transit'],
      ['unknown', '[Picking up the goods]拆板提货中', 'in_transit'],
      // Japan Post's delivery office keeping the item before its round, as Track123 relays it.
      ['unknown', 'Retention', 'in_transit'],
      // Emirates Post's counter intake, its processing and its dispatch, as a provider relays them without their codes.
      ['unknown', 'Received at counter', 'accepted'], ['unknown', 'Shipment under Processing', 'in_transit'],
      ['unknown', 'Received - shipment under processing', 'in_transit'], ['unknown', 'Shipped to EXAMPLE CITY', 'in_transit'],
      // BFE's US origin hub taking a parcel in, the place first.
      ['bfe-express', 'Example City,CA 00000, Arrived at Origin Hub', 'in_transit'],
    ] as const) expect(answer(carrier, null, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    for (const [carrier, code, wording, stage] of [
      ['17feia', '运输途中', 'on the way, departed from facility', 'in_transit'],
      ['deppon', 'APPT_REDELIVER', '预计12月12日为您派送，如有疑问可联系派送部门电话', 'in_transit'],
      ['israel-post', '8', '… - בתהליך העברה לנמען', 'out_for_delivery'],
      // SF's delivering partner abroad holding the parcel after the import clearance.
      ['sf-express', '230', 'Shipment in transit at 【HU,Example】, please wait in patience', 'in_transit'],
      ['sf-express', '231', 'Shipment in transit at 【HU,Example】, please wait in patience', 'in_transit'],
    ] as const) expect(answer(carrier, code, wording), `${carrier}: ${code} ${wording}`).toEqual(mapped(stage));
    // iMile's round out for delivery with the hotline a stored wording keeps.
    expect(answer('imile', '1003', 'Our delivery associate is out for delivery. Customer Service Hotline:')).toEqual(mapped('out_for_delivery'));
    // Rows recorded before the providers left them out as no scan: a notice, a booked flight and a bare time.
    for (const wording of ['DATA PREVISTA DE ENTREGA', '预计11.4航班/Scheduled flight on November 4st', '[Expected Flight]预计12月11号航班', '(10:20)']) {
      expect(answer('unknown', null, wording), wording).toEqual(gap);
    }
    // Shadowfax's change of the destination's pin code, as Ship24 relays it: a change to the order, not a scan.
    expect(answer('unknown', null, 'Pin code of the destination updated to 100000')).toEqual(gap);
    // Huaya's booked flight running late moves nothing.
    expect(answer('huaya-express', null, '航班延误，预计23号的航班Flight delay. The flight scheduled for the 23rd is expected to be delayed.')).toEqual(gap);
    // A truncated or longer sentence stays unread.
    expect(answer('speedpak', null, 'ITEM ARRIVED AT THE COLLECTION POINT')).toEqual(unknown);
    expect(answer('unknown', null, "La spedizione e' partita dal centro")).toEqual(unknown);
    // USPS's closed missing-mail search, with and without the scan's place, is left out with its reason.
    for (const wording of ['Package Research Case Closed', 'Package Research Case Closed, Example City, ZZ']) {
      expect(answer('unknown', null, wording), wording).toEqual(gap);
    }
    expect(answer('unknown', null, 'Package Research Case Closed, Example City, ZZ, Example')).toEqual(unknown);
    // A provider's note of the local post's number is left out with its reason.
    expect(answer('unknown', null, 'The local post tracking number for this parcel is EX000000000IL. You can use this to track your parcel through the tracking page of the local postal service.'))
      .toEqual(gap);
  });

  it.each([
    'airways-courier-in', 'akis-express', 'big-smart', 'deliveright', 'pelican-express', 'huanyi-international', 'tocinda', 'four-seasons-fly', 'superb-express', 'conwest-logistics', 'emole-express', 'brics56', 'global-express-tz', 'ambro-express', 'apg-ecommerce', 'bigfoot-express', 'biz-courier', 'cvc', 'diakinisis', 'abuja-errands', 'makizto', 'tinikaa', 'vipex', 'parcelgrid', 'shaq-express', 'karibu-parcels', 'tumaboda',
    'delivery-auto', 'faster-shipe', 'fastway-za', 'first-flight-me', 'gbs-broker', 'gls-ca', 'gollog', 'herona-express', 'hop-envios',
    'interlogistica', 'intertown-transport', 'intras-jp', 'jas-worldwide', 'jkj-express', 'king-kong-express', 'lafasta', 'lex-th', 'm24-logistics',
    'masspack', 'moran-transportation', 'option-couriers', 'primetime-express', 'pxc-pacific', 'rayspeed', 'relay-express', 'rhenus-it',
    'sentral-cargo', 'shipgce', 'sway', 'tamex', 'tig-freight', 'tiui', 'uof-express', 'usea-express', 'velocity-express-in', 'wangjing-3cq',
    'x-trac', 'xindus', 'magnum-transportation', 'international-bridge', 'peru-box-air', 'postplus', 'tdv-group', 'oxperta-express',
    'go-rush',
    'annto', 'airmia', 'wochi-international', 'lianyu-international',
    'max-express-ae', 'ddu-express',
    'aics', 'khubani-air-pack', 'horche-global', 'jingshengxin',
    'collicare', 'samus', 'pigeon-express', 'transpress', 'credifin', 'gle-colombia', 'dimex', 'nord-wheel', 'cargo-partner',
    'gk-global-kr', 'svuum', 'hop-nhat', 'ltl-kr', 'pickup-mtaani',
    'un-line', 'postaplus', 'maple-logistics', 'triton-express', 'daiichi', 'hey-couriers', 'ncs-courier',
    'flyking', 'best-express-my', 'j-and-t-my', 'ghana-post', 'steadfast', 'idexpress', 'buffalo-ex', 'ghn',
    'asap-couriers', 'pack-man', 'interlogistica', 'surat-kargo', 'omgo', 'kargoturk', 'flecha-amarilla', 'intras-jp', 'xiangtai', 'skynet-worldwide',
  ])('answers %s by the code and wording its statuses.json records', (carrier) => {
    // A key the adapter stages by more than the scan keeps: GOLLOG's OND by the waybill's delivery type, Sentral Cargo's badges.
    const elsewhere = new Set(['gollog OND Saiu para entrega', 'sentral-cargo  Delivered', 'sentral-cargo  On Process']);
    const { entries } = JSON.parse(readFileSync(path.join(carriers, carrier, 'statuses.json'), 'utf8')) as
      { entries: { code?: string; wording: string; stage?: string }[] };
    for (const { code, wording, stage } of entries) {
      const expected = elsewhere.has(`${carrier} ${code ?? ''} ${wording}`) ? unknown : stage ? mapped(stage) : gap;
      expect(answer(carrier, code ?? null, wording), `${code ?? ''} ${wording}`).toEqual(expected);
    }
  });

  it('answers a wording it says in plain words, or spells right, as its statuses.json records it', () => {
    const lost: string[] = [];
    for (const carrier of Object.keys(STATUS_MAPS)) {
      const { entries } = JSON.parse(readFileSync(path.join(carriers, carrier, 'statuses.json'), 'utf8')) as
        { entries: { code?: string; wording?: string; stage?: string; confirmedBy?: string }[] };
      for (const { code, wording, stage, confirmedBy } of entries) {
        if (!wording || !stage || confirmedBy !== 'live' || normalizeStatusWording(wording) === wording.trim().split(/\s+/).join(' ').toLocaleLowerCase('en-US').slice(0, 500)) continue;
        const said = answer(carrier, code ?? null, wording);
        if (said.kind !== 'mapped' || said.stage !== stage) lost.push(`${carrier} ${code ?? ''} ${wording}`);
      }
    }
    expect(lost).toEqual([]);
  });

  it("answers customs releases, a return's awaited collection, the posting country's EDI rows and J&T Mexico's rows under YunExpress", () => {
    expect(answer('skypostal', 'CAC', 'CLEARANCE AUTHORIZED BY CUSTOMS')).toEqual(mapped('in_transit'));
    expect(answer('shipentegra', null, 'Received into final destination country')).toEqual(mapped('in_transit'));
    expect(answer('shipentegra', null, 'Customs cleared and lodged with local Post')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OCE', 'DETAINED BY LOCAL CUSTOMS FOR INSPECTION')).toEqual(mapped('customs'));
    expect(answer('js-express', 'OCP', 'ITEM HAS BEEN PRESENTED TO CANADA BORDER SERVICES AGENCY FOR CUSTOMS REVIEW.')).toEqual(mapped('customs'));
    expect(answer('js-express', 'DCF', 'POST CUSTOMS EXAMINATION - GOODS RELEASED')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'EXPECTED DELIVERY DATE UPDATED')).toEqual(gap);
    expect(answer('shouwu', null, 'RELEASED FROM IMPORT CUSTOMS')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'THE SHIPMENT HAS BEEN SENT TO THE NEXT STATION')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'ARRIVED AT FACILITY')).toEqual(mapped('in_transit'));
    expect(answer('total-express', '161', 'AGUARDANDO COLETA REVERSA')).toEqual(mapped('registered'));
    expect(answer('correos-el-salvador', '8', 'Insertar envío en saca (salida)')).toEqual(mapped('in_transit'));
    expect(answer('correos-el-salvador', '12', 'Enviar envío al extranjero (recibido por EDI)')).toEqual(mapped('in_transit'));
    expect(answer('packeta', null, 'We are now preparing your parcel for the journey to Z-BOX Example Town, Example Street 1')).toEqual(mapped('in_transit'));
    expect(answer('cn-express-za', null, 'Your parcel is currently at our sorting hub in Example Town and will depart to the delivery destination on the next available linehaul.'))
      .toEqual(mapped('in_transit'));
    expect(answer('cn-express-za', null, 'Your parcel is currently in transit between our Example Town and Sample Town depots.')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, '【Example Town Example State】【HQ-MEX.PDV】¡Recolección exitosa!. El mensajero de J&T asignado Example Courier recolectó tu envío. Si requieres mayor información, contáctanos al: 5500000000'))
      .toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, '【Example Town】Tu envío ha salido de【MEXICO.SC】con destino a【EXAMPLE.SC】')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, '【Example Town】Tu envío ha llegado a【MEXICO.SC】')).toEqual(mapped('in_transit'));
  });

  it("answers UPS's second missed delivery, 4PX's coded copy of DHL's way to DHL, JS Express's line rows, PTT's foreign domestic dispatch and the recipient's instructions a provider relays", () => {
    expect(answer('ups', 'KX', 'We missed you again. A final attempt will be made the next business day.')).toEqual(mapped('failed_attempt'));
    expect(answer('four-px', 'FPX_O_MSCAN', 'The shipment is in transit to dhl')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', '到达收货点')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', '过港中')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', '航班已飞，待落地')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', '航班已落地，清关中')).toEqual(mapped('customs'));
    expect(answer('js-express', 'OIT', 'Shipment arrived at facility')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Shipment departed from facility')).toEqual(mapped('in_transit'));
    expect(answer('ptt', null, 'Gönderi Yurt Içi Merkezine Sevk Edildi Send item to domestic location (Inb)')).toEqual(mapped('in_transit'));
    expect(answer('unknown', null, 'Delivery instructions are provided by the recipient.')).toEqual(gap);
  });

  it("answers an airline's booking of the air waybill on a flight, as the providers relay it, as registered", () => {
    expect(answer('unknown', null, 'Shipment Booked. 1 Pieces/14 kg. Flight XX0018 AAA → BBB. ETD 01-Jan-2030 20:15:00. ETA 02-Jan-2030 14:20:00'))
      .toEqual(mapped('registered'));
    expect(answer('unknown', null, 'Shipment Booked. 12 Pieces/120.5 kg. Flight XX6102 BBB -> CCC. ETD 3-Jan-2030 04:10. ETA 3-Jan-2030 14:10.'))
      .toEqual(mapped('registered'));
    // The same booking in an airline's status line with its code, flight and pieces.
    expect(answer('unknown', null, 'Shipment booked (BKD). Flight: XX0000. Pieces: 1')).toEqual(mapped('registered'));
    // A booking without its flight or schedule says nothing of the waybill's leg.
    expect(answer('unknown', null, 'Shipment Booked.')).not.toEqual(mapped('registered'));
    expect(answer('unknown', null, 'Shipment booked (BKD)')).not.toEqual(mapped('registered'));
  });

  it("answers BH Pošta's item and háček-less import rows, DHL Freight's export preparation and JRT's airline hand-over by their own maps", () => {
    expect(answer('bh-posta', null, 'Otprema pošiljke na carinu - Uvoz')).toEqual(mapped('customs'));
    expect(answer('bh-posta', null, 'Prispijeće pošiljke u izmjenicnu poštu - Uvoz')).toEqual(mapped('in_transit'));
    expect(answer('dhl-freight', null, 'Shipment in warehouse - shipment prepared for export')).toEqual(mapped('in_transit'));
    expect(answer('jrt', null, 'Hand over to airline')).toEqual(mapped('in_transit'));
  });

  it("answers CNE's relay of SENGI's airport arrival, Austrian Post's airport row abroad and SENGI's coded rows under Poste Italiane", () => {
    expect(answer('cne', '2', 'Arrived at Destinated Airport')).toEqual(mapped('in_transit'));
    expect(answer('austrian-post', 'EXP', 'Sendung ist am Flughafen angekommen und ins Zielland unterwegs.')).toEqual(mapped('in_transit'));
    expect(answer('poste-italiane', '60', 'Customs clearance completed')).toEqual(mapped('in_transit'));
    expect(answer('poste-italiane', '70', 'In transit to last mile operator')).toEqual(mapped('in_transit'));
    expect(answer('latvijas-pasts', '73', 'Item held at delivery facility')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Shipping Label Created')).toEqual(mapped('registered'));
  });

  it("answers Austrian Post's logistics-centre row, Shouwu's relayed last-mile round and SXW Express's door delivery and the recipient's instructions", () => {
    expect(answer('austrian-post', 'BAU', 'Sendung im Logistikzentrum in Bearbeitung')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'Entered into handheld device of the courier')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'Handed over to the courier')).toEqual(mapped('out_for_delivery'));
    expect(answer('shouwu', null, 'Delivered at the neighbours')).toEqual(mapped('delivered'));
    expect(answer('sxw-express', null, 'The parcel was delivered at the door.')).toEqual(mapped('delivered'));
    expect(answer('sxw-express', null, 'Delivery instructions are provided by the recipient.')).toEqual(gap);
  });

  it("answers MailAmericas' rows ePost Global relays by their codes, its label as a notice, and SHENGAO's, Shouwu's, UPS's and DPD Germany's new rows", () => {
    expect(answer('epost-global', 'LM-2', 'Delivery office - In distribution with postman.')).toEqual(mapped('out_for_delivery'));
    expect(answer('epost-global', 'LM-7', 'Delivery office - Recipient Absent.')).toEqual(mapped('failed_attempt'));
    expect(answer('epost-global', 'AD-1', 'Destination customs - Received .')).toEqual(mapped('customs'));
    expect(answer('epost-global', 'RC-0', 'Deliver to distributor')).toEqual(mapped('in_transit'));
    expect(answer('epost-global', 'OC-1', 'Order created - Label generated.')).toEqual(gap);
    // DAI Post's code without a dash stays read by its wording.
    expect(answer('epost-global', 'AD01', 'Synthetic unrecognized partner wording')).toEqual({ kind: 'unknown' });
    expect(answer('shengao', null, 'Package being sent to the airport for flight arrangement.')).toEqual(mapped('in_transit'));
    expect(answer('shengao', null, 'Expected flight date is 1-8.')).toEqual(gap);
    for (const wording of ['预计2号航班【Expect flight 2th.】', '预计21号航班【Expect flight 21st.】']) expect(answer('shengao', null, wording), wording).toEqual(gap);
    expect(answer('shouwu', null, 'The package has arrived at the airport and is waiting to be loaded for takeoff')).toEqual(mapped('in_transit'));
    expect(answer('ups', '2Y', 'Due to operating conditions, your package may be delayed. / Delivery will be delayed by one business day.')).toEqual(mapped('in_transit'));
    expect(answer('dpd-de', null, 'Parcel handed to DPD Pickup station by consignor.')).toEqual(mapped('accepted'));
  });

  it("answers the wordings 10 carriers showed without a map entry, among them HuaHan's USPS relays with the facility first, Hong Kong Post's customs data sent ahead and Correios's collection round", () => {
    for (const [carrier, code, wording, stage] of [
      // USPS taking over a parcel HuaHan accepted in China: on the way, with the facility before the event or not.
      ['huahan', 'IA', 'EXAMPLE IL DISTRIBUTION CENTER, Accepted at USPS Facility', 'in_transit'],
      ['huahan', 'IA', 'EXAMPLE IL DISTRIBUTION CENTER, Arrived at USPS Facility', 'in_transit'],
      ['huahan', 'IA', 'EXAMPLE CA DISTRIBUTION CENTER, On the Way, Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE CA DISTRIBUTION CENTER on January 1, 2026 at 8:00 pm. The item is currently in transit to the destination.', 'in_transit'],
      ['huahan', 'ND', 'On the Way, In Transit to Next Facility -> Your package is moving within the USPS network and is on track to be delivered to its final destination. As of January 1, 2026 at 7:00 am, it is currently in transit to the next facility.', 'in_transit'],
      ['huahan', 'CB', 'EXAMPLE IL DISTRIBUTION CENTER, Departed USPS Facility', 'in_transit'],
      ['huahan', 'IA', 'In transito, la spedizione è in transito', 'in_transit'],
      ['hongkong-post', null, 'Customs clearance information submitted to the destination customs', 'in_transit'],
      ['hongkong-post', null, 'Arrived at processing centre', 'in_transit'],
      ['ceska-posta', '-K', 'The consignment is being transported to Balikovna.', 'in_transit'],
      ['correios-br', 'CO/03', 'Carteiro saiu para coleta do objeto', 'in_transit'],
      ['correios-br', null, 'Carteiro saiu para coleta do objeto', 'in_transit'],
      ['fsqh', null, '航班起飞，预计航班落地时间（12.4）', 'in_transit'],
      ['fsqh', null, '航班起飞，预计航班落地时间（1.24）', 'in_transit'],
      ['shouwu', null, 'iMile Example DC Center,Received,【iMile Example DC Center】Your order has been received.', 'in_transit'],
      ['skypostal', 'OUC', 'OUT OF CONTAINER', 'in_transit'],
      ['skypostal', 'DBC', 'DELAY BEYOND OUR CONTROL', 'in_transit'],
      ['techlink', 'InTransit_Other', 'In transport', 'in_transit'],
      ['whatsship', '649', '[UK] Express Transfer, Please Wait Patiently', 'in_transit'],
      ['yanwen', null, '出荷準備中', 'in_transit'],
      ['shouwu', null, 'Depart from facility to service provider', 'in_transit'],
    ] as const) expect(answer(carrier, code, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    // HuaHan's facility before USPS's event is letters and spaces, at most 60: a longer one, one with a digit, another
    // event after it or USPS's event inside a sentence stays unread.
    for (const wording of ['EXAMPLE IL DISTRIBUTION CENTER, Synthetic wording', `${'EXAMPLE '.repeat(9)}CENTER, Arrived at USPS Facility`,
      'Example 01, Accepted at USPS Facility', 'Not accepted at USPS Facility']) expect(answer('huahan', 'IA', wording), wording).toEqual(unknown);
    // FSQH's flight row with mismatched brackets and Shouwu's depot row with another sentence stay unread.
    expect(answer('fsqh', null, '航班起飞，预计航班落地时间（12.4)')).toEqual(unknown);
    expect(answer('shouwu', null, 'Example DC Center,Received,【Example DC Center】Synthetic wording.')).toEqual(unknown);
  });

  it("answers the wordings 10 carriers showed without a map entry, among them MailAmericas's branch drop-off after a round, UPS's access point reattempt, Yanwen's round with its hour and Shouwu's rows after the country and its code", () => {
    for (const [carrier, code, wording, stage] of [
      ['yanwen', null, 'Out for Delivery, Expected Delivery by 9:00pm', 'out_for_delivery'],
      ['yanwen', null, 'Out for Delivery, Expected Delivery by 10:30am', 'out_for_delivery'],
      ['purolator', '2500', 'Picked up by Purolator', 'accepted'],
      ['correios-br', 'PAR/21', 'Informações enviadas para análise da autoridade aduaneira/órgãos anuentes', 'customs'],
      ['dpex', '23', 'Sorted to Destination', 'in_transit'],
      ['ups', '7A', 'Unable to deliver to UPS Access Point™; will reattempt delivery to UPS Access Point™ the next business day', 'failed_attempt'],
      ['ups', '02', 'Your delivery will be rescheduled.', 'in_transit'],
      ['mailamericas', 'DV-1', 'Last Mile Return: Dropped off at Branch', 'failed_attempt'],
      ['shengao', null, "Arrived at XX Example O'Example International Airport", 'in_transit'],
      ['shengao', null, 'Package in transit', 'in_transit'],
      ['shengao', null, '您的物品已到达华东仓', 'accepted'], ['shengao', null, '您的物品已离开华东仓', 'in_transit'],
      ['shengao', null, '出口申报完成', 'in_transit'], ['shengao', null, '抵达机场', 'in_transit'], ['shengao', null, '起飞', 'in_transit'],
      ['shouwu', null, 'Mainland China, CN, Arrived at origin facility', 'in_transit'],
      ['shouwu', null, 'Mainland China CN Departed from sort facility', 'in_transit'],
      ['shouwu', null, 'Customs export clearance completed', 'in_transit'],
      ['shouwu', null, 'Export declaration has been completed', 'in_transit'],
      ['shouwu', null, 'Package arrived at destination country', 'in_transit'],
      ['shouwu', null, 'Package handed over to airline', 'in_transit'],
      ['yunexpress', null, 'Arrived at the warehouse of Customs Broker', 'customs'],
      ['yunexpress', null, 'Indoor Sorting - Ready For Delivery', 'in_transit'],
      ['yunexpress', null, 'Inward MC - Automation Acceptance', 'in_transit'],
      ['yunexpress', null, 'Outward Mail Centre Automation Acceptance', 'in_transit'],
      ['imile', '1003', 'Delivery attempt finished,return to Local logistics company warehouse.', 'failed_attempt'],
    ] as const) expect(answer(carrier, code, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    // Yanwen's round without an hour on the clock it gives, an arrival SHENGAO names at no airport and a wording
    // Shouwu's map does not know after the country and its code stay unread.
    expect(answer('yanwen', null, 'Out for Delivery, Expected Delivery by 21:00')).toEqual(unknown);
    expect(answer('shengao', null, 'Arrived at Example pickup point')).toEqual(unknown);
    expect(answer('shouwu', null, 'Mainland China, CN, Synthetic wording')).toEqual(unknown);
  });

  it("answers the wordings 13 carriers showed without a map entry, among them SPS's delivery left where agreed, Passport's customs hand-over, UPS's x-ray delay and DPD China's pickup-point notice", () => {
    for (const [carrier, code, wording, stage] of [
      ['bestfulfill', 'InTransit_Other', 'The shipment is in domestic transit', 'in_transit'],
      ['cj-packet', null, 'In transit', 'in_transit'],
      ['correios-br', 'FC/07', 'Objeto não entregue - carteiro não atendido', 'failed_attempt'],
      ['correios-br', 'FC/08', 'Sua entrega ou retirada nos Correios pode levar mais tempo do que o previsto', 'in_transit'],
      ['dpd-cn', null, 'Notification sent, parcel available in Pudo or collection point ( PUDO INFO: RELAIS TEST 1 RUE EXEMPLE 75001 PARIS FRA )', 'ready_for_pickup'],
      ['dpd-pt', '712', 'ENTREGA ANTECIPADA', 'in_transit'], ['dpd-pt', '526', 'REENCAMINHAMENTO PICKUP', 'in_transit'],
      ['jcex', null, 'Notified customs broker for pickup.', 'customs'], ['jcex', null, 'Receipt of goods at the cargo terminal.', 'in_transit'],
      ['jd-logistics', '1020', 'Arrived at Warehouse', 'accepted'],
      ['passport', null, 'Origin warehouse. received at origin warehouse', 'accepted'], ['passport', null, 'Origin warehouse. processed', 'in_transit'],
      ['passport', null, 'Wi – intermediate warehouse. package reception at intermediate warehouse', 'in_transit'],
      ['passport', null, 'Wi – intermediate warehouse. processed', 'in_transit'],
      ['passport', null, 'In transit to destination country. in transit to the airport', 'in_transit'],
      ['passport', null, 'Destination customs. received by destination customs', 'customs'], ['passport', null, 'Destination customs. released', 'in_transit'],
      ['passport', null, 'Destination customs. hand over to last mile provider', 'in_transit'],
      ['passport', null, 'Received in destination office. transit to the destination office', 'in_transit'],
      ['passport', null, 'Received in destination office. sorting center', 'in_transit'],
      ['passport', null, 'Received in destination office. received by last mile provider', 'in_transit'],
      ['passport', null, 'Delivery office. received at branch', 'in_transit'],
      ['shouwu', null, 'The instruction data for this shipment have been provided by the sender to DHL electronically.', 'registered'],
      ['shouwu', null, 'The shipment is in transit to DHL.', 'in_transit'],
      ['slovak-parcel-service', '70', 'Doručený (Odloženie)', 'delivered'], ['slovak-parcel-service', '443', 'prevzatie z PT', 'in_transit'],
      ['speedpak', null, 'Arrived at GOFO Regional Hub', 'in_transit'],
      ['ups', 'SX', "Your package is in transit. We're updating plans to schedule your delivery.", 'in_transit'],
      ['ups', 'G9', 'Your package may be delayed due to a required x-ray inspection.', 'in_transit'],
      ['ups', 'UG', "The package is being held for a future delivery date. We'll attempt to deliver on the date requested.", 'in_transit'],
      ['yanwen', null, 'Parcel is on the way to destination country', 'in_transit'],
    ] as const) expect(answer(carrier, code, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    // Passport's map reads its wordings whatever their case; without its pickup point DPD China's notice stays unread.
    expect(answer('passport', null, 'DESTINATION CUSTOMS. HAND OVER TO LAST MILE PROVIDER')).toEqual(mapped('in_transit'));
    expect(answer('dpd-cn', null, 'Notification sent, parcel available in Pudo or collection point ( PUDO INFO: )')).toEqual({ kind: 'unknown' });
  });

  it("answers the wordings 13 carriers showed without a map entry, among them Yanwen's courier handover, GOFO's line haul, SEUR's refusal and APC's left as instructed, and passes over forecasts", () => {
    for (const [carrier, code, wording, stage] of [
      ['apc-overnight', null, 'Left As Instructed', 'delivered'], ['apc-overnight', null, 'Collected', 'accepted'],
      ['cdek', 'PARTNER_DELIVERS', 'Доставляется партнёром', 'in_transit'], ['cdek', 'TRANSFERRED_TO_PARTNER', 'Передан партнёру', 'in_transit'],
      ['cdek', 'CUSTOM_CLEARANCE_COMPLETED', 'Таможенное оформление завершено', 'in_transit'],
      ['cdek', 'RECEIVER_COUNTRY_CUSTOM_CLEARANCE', 'Таможенное оформление в стране назначения', 'customs'],
      ['chronopost', 'A1', "Colis retardé durant l'acheminement", 'in_transit'],
      ['dpd-cn', null, 'Arrived at Pudo or collection point ( PUDO INFO: RELAIS TEST 1 RUE EXEMPLE 75001 PARIS FRA )', 'ready_for_pickup'],
      ['jrt', '200', 'Loaded on Vehicle', 'in_transit'], ['jrt', null, 'Arrived at GOFO Regional Hub', 'in_transit'],
      ['jrt', '201', 'Arrived at GOFO Delivery Station', 'in_transit'], ['jrt', '205', 'Delivered, Door/Yard.', 'delivered'],
      ['jrt', null, 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at 1-800-555-01', 'delivered'],
      ['landmark-global', null, 'Tendered to International Gateway.', 'in_transit'],
      ['seur', 'LI542', 'RECHAZADO POR EL RECEPTOR. PUEDES REPROGRAMAR LA ENTREGA. PARA EXPORTACIÓN VE AL ÁREA DE SOPORTE.', 'exception'],
      ['shengao', null, '航班抵达【Flight arrival】', 'in_transit'],
      ['shengao', null, '拆板作业中，等待取货通知【Under destuffing, waiting for pickup instructions.】', 'in_transit'],
      ['speedpak', null, 'Shipment is on hold', 'exception'],
      ['takesend', null, 'Next stop, airport of destination', 'in_transit'],
      ['tsjy', null, '【美国】安排投递', 'out_for_delivery'], ['tsjy', null, '到达寄达地处理中心', 'in_transit'],
      ['xinshi-tongda', null, 'Registered by last mile carrier', 'in_transit'], ['xinshi-tongda', null, 'Customs export clearance completed', 'in_transit'],
      ['xinshi-tongda', null, 'Package in transit to destination country', 'in_transit'], ['xinshi-tongda', null, 'Package arrived at destination country', 'in_transit'],
      ['xinshi-tongda', null, 'Package picked up by last-mile carrier', 'in_transit'],
      ['yanwen', null, 'Time at which your consignment was mailed', 'accepted'], ['yanwen', null, 'Closure posting list', 'in_transit'],
      ['yanwen', null, 'Depart from facility to service provider', 'in_transit'], ['yanwen', null, 'Arrived at the International airport', 'in_transit'],
      ['yanwen', null, 'begin cleance', 'customs'], ['yanwen', 'LH30', 'Airport shipment pickup', 'in_transit'],
      ['yanwen', null, 'Customs Clearance Completed', 'in_transit'],
      ['yanwen', null, 'Warehouse handover, awaiting scanning, extraction, and internet access', 'in_transit'],
      ['yanwen', null, 'Your package has been handed over to the courier supplier', 'in_transit'],
      ['yanwen', null, 'On the way', 'in_transit'], ['yanwen', null, 'Scan receipt', 'in_transit'],
    ] as const) expect(answer(carrier, code, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    for (const [carrier, wording] of [
      ['xinshi-tongda', 'Last mile label is printed'], ['xinshi-tongda', '预计配载航班12月3日,Expected flight on December 3th'],
      ['yanwen', 'Estimated Time of Departure11/30 03:35'], ['yanwen', 'Estimated Time of Arrival11/30 09:05'], ['yanwen', 'Estimated Time of Arrival 1/2 21:40'],
    ] as const) expect(answer(carrier, null, wording), `${carrier}: ${wording}`).toEqual(gap);
    // With its pickup point left blank, or without its day or its time, a row stays unread.
    expect(answer('dpd-cn', null, 'Arrived at Pudo or collection point ( PUDO INFO: )')).toEqual({ kind: 'unknown' });
    expect(answer('yanwen', null, 'Estimated Time of Departure')).toEqual({ kind: 'unknown' });
    expect(answer('tsjy', null, '安排投递【美国】')).toEqual({ kind: 'unknown' });
  });

  it("answers Chronopost's failed delivery under PA as under RC, and leaves JS Express's preferred-place notice without a stage", () => {
    const failed = "Echec de livraison, en attente d'instructions pour nouvelle livraison";
    expect(answer('chronopost', 'PA', failed)).toEqual(mapped('failed_attempt'));
    expect(answer('chronopost', 'RC', failed)).toEqual(mapped('failed_attempt'));
    expect(answer('js-express', 'OIT', 'A preferred location was designated as a reception option for this shipment.')).toEqual(gap);
  });

  it("answers Yanwen's relayed US last-mile hand-over as DHL eCommerce's map does", () => {
    const tendered = 'TENDERED TO DELIVERY SERVICE PROVIDER, ALLOW 1-3 DAYS FOR UPDATES FOR PACKAGES WITHIN THE US';
    expect(answer('yanwen', null, tendered)).toEqual(mapped('in_transit'));
    expect(answer('dhl-ecommerce', null, tendered)).toEqual(mapped('in_transit'));
  });

  it("answers Anjun's retained parcel, PostNL's X02, SXW Express's import rows, JRT's station arrival, Yanwen's South African scan and SPT Express's hand-over leg by their own maps", () => {
    expect(answer('anjun', 'retained_item', 'Pacote temporariamente armazenado no ponto de rede, aguardando processamento adicional')).toEqual(mapped('in_transit'));
    expect(answer('spring-gds', 'X02', 'Yes! Your shipment has arrived in the destination country')).toEqual(mapped('in_transit'));
    for (const wording of ['Departed from overseas hub', '保税搬出', '通关完成']) expect(answer('sxw-express', null, wording), wording).toEqual(mapped('in_transit'));
    expect(answer('jrt', null, 'Delivery, Your order has arrived at 【EXAMPLE 01】')).toEqual(mapped('in_transit'));
    expect(answer('yanwen', null, 'Your parcel is currently intransit. Site: EXAMPLE JHB')).toEqual(mapped('in_transit'));
    expect(answer('sptexp', null, 'In Transit to Service Provider')).toEqual(mapped('in_transit'));
  });

  it("answers the flight and clearance rows of the Hualei lines, CJ Packet's and OMGO's station rows by template, iMile's labelled rows the lines relay, Techlink's pickup code with its wording and TOPYOU's PostNL rows", () => {
    for (const [carrier, wording, stage] of [
      ['byt', 'MAWB Received', 'in_transit'], ['byt', 'Customs clearance in progress', 'customs'],
      ['jrt', 'Parcel landed, awaiting customs clearance', 'customs'], ['jrt', 'Parcel handed over to warehouse, awaiting pickup & delivery', 'in_transit'],
      ['shengao', '货物电子信息已经收到', 'registered'], ['shengao', 'Arrived at customs clearance warehouse', 'customs'],
      ['shengao', 'Received, 【Example Center】Your order has been received.', 'in_transit'],
      ['shengao', '航班二程中转，预计当地时间9号到达目的地：The flight has a stopover on the second leg and is expected to arrive at the destination on the 9th local time.', 'in_transit'],
      ['cj-packet', '【Example Point,Example City,CN】Shipment loaded, prepare to send to next station.', 'in_transit'],
      ['cj-packet', 'Order information has been received and ready for pickup', 'registered'],
      ['omgo', 'Parcel received at Example Sorting Centre.', 'accepted'], ['omgo', 'Parcel departure in Example Sorting Centre.', 'in_transit'],
      ['komon-express', 'Delivery, Your order has assigned delivery drvier.', 'in_transit'], ['komon-express', '快件正在清关', 'customs'],
      ['dayone', 'Start Customs Clearence', 'customs'], ['dhlink', 'Your package is being prepared by the sender and will be handed over to us soon', 'registered'],
      ['huahan', 'Out for Delivery, Your shipment is out for delivery', 'out_for_delivery'],
    ] as const) expect(answer(carrier, null, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    for (const [carrier, wording] of [['jrt', 'Parcel scheduled for flight departure on 01-02'], ['shengao', 'Estimated departure is January 2th'],
      ['shengao', '航空排航，预计2号起飞: Flight scheduled, expected to take off on the 2th']] as const) expect(answer(carrier, null, wording), wording).toEqual(gap);
    expect(answer('techlink', 'CustomsAgent_Pickup', 'The customs clearance agent has collected the parcel.')).toEqual(mapped('customs'));
    expect(answer('techlink', 'Customs_Cleared', 'Import customs cleared')).toEqual(mapped('in_transit'));
    expect(answer('techlink', 'InTransit_Other', 'Sorted for delivery')).toEqual(mapped('in_transit'));
    // Swiss Post's arrival at the office that delivers the parcel: the pickup code says nothing of a pickup on its own.
    expect(answer('techlink', 'AvailableForPickup', 'Arrival at the collection/delivery point')).toEqual(mapped('in_transit'));
    expect(answer('techlink', 'AvailableForPickup', 'Example wording')).toEqual(unknown);
    expect(answer('topyou', '15', 'Consignment received at the PostNL Acceptance Centre')).toEqual(mapped('in_transit'));
  });

  it("answers Lingdong's relayed USPS rows with their sentence or not and the return to the sender, HuaHan's Canadian line partner rows and Longmao International's rows", () => {
    for (const [carrier, wording, stage] of [
      ['lingdong', 'Accepted at USPS Facility', 'in_transit'], ['lingdong', 'Departed USPS Facility', 'in_transit'],
      ['lingdong', 'Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE CITY, IL 00000 on January 2, 2026 at 3:04 am. The item is currently in transit to the destination.', 'in_transit'],
      ['lingdong', 'Dispatched from USPS International Service Center', 'in_transit'], ['lingdong', 'Arrived at Military Post Office', 'in_transit'],
      ['lingdong', 'Customs Clearance', 'customs'],
      ['lingdong', 'Returned to Sender', 'exception'], ['lingdong', 'Return to Sender Processed', 'exception'],
      ['lingdong', 'Delivered, To Original Sender -> Your item was delivered to the original sender at 3:04 am on January 2, 2026 in EXAMPLE TOWN, IL 00000.', 'returned'],
      ['huahan', 'Picked up', 'in_transit'], ['huahan', 'Consignment received at transit point', 'in_transit'], ['huahan', 'Start site transport shipment', 'in_transit'],
      ['huahan', 'Export released', 'in_transit'], ['huahan', 'Flight arrived', 'in_transit'], ['huahan', 'Under clearance', 'customs'],
      ['huahan', 'Item was released by customs and is now with Canada Post for processing', 'in_transit'], ['huahan', 'Item departed', 'in_transit'],
      ['longmao-international', '订单信息已收到', 'registered'], ['longmao-international', 'TRACKING NUMBER ALLOCATED TO PARCEL', 'registered'],
      ['longmao-international', '进入分拨中心', 'accepted'], ['longmao-international', '到达收货点', 'in_transit'],
      ['longmao-international', 'Arrived at origin facility', 'in_transit'], ['longmao-international', 'EXPORT CUSTOMS CLEARED', 'in_transit'],
      ['longmao-international', 'ARRIVED AT DESTINATION AIRPORT', 'in_transit'],
    ] as const) expect(answer(carrier, null, wording), `${carrier}: ${wording}`).toEqual(mapped(stage));
    // A sentence after a status the map does not list says nothing.
    expect(answer('lingdong', null, 'Example status -> Your item is at an example place.')).toEqual(unknown);
    expect(answer('longmao-international', null, 'DELIVERY INSTRUCTIONS ADDED')).toEqual(gap);
  });

  it("answers GOFO's last-mile rows DHLink relays and Delnext's transit and unavailable pickup point", () => {
    expect(answer('dhlink', null, 'Package departed from sorting center')).toEqual(mapped('in_transit'));
    expect(answer('dhlink', null, 'Preparing for delivery')).toEqual(mapped('in_transit'));
    expect(answer('dhlink', null, 'Delivery failed, type: Recipient absent or address unreachable. We will redeliver as soon as possible. Please be patient and keep in touch.'))
      .toEqual(mapped('failed_attempt'));
    expect(answer('dhlink', null, 'Delivery failed, type: Refused. We will redeliver as soon as possible.')).toEqual(mapped('failed_attempt'));
    expect(answer('delnext', null, 'Em trânsito para o destino')).toEqual(mapped('in_transit'));
    expect(answer('delnext', null, 'Ponto de recolha não disponível')).toEqual(mapped('exception'));
  });

  it("answers 4PX's relayed delivery-date and preferred-place notices as gaps, and J&T Mexico's problem parcel, Correios's customs selection, Passport's first leg, JS Express's courier leg and YDH's iMile row by their own maps", () => {
    expect(answer('four-px', 'FPX_O_IR', 'Expected delivery date updated')).toEqual(gap);
    expect(answer('four-px', 'FPX_O_IR', 'A preferred location was designated as a reception option for this shipment.')).toEqual(gap);
    expect(answer('four-px', null, 'Your parcel delivery date has changed, it will be delivered on: Friday, May 1, 2026'))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    expect(answer('j-and-t-mx', null, 'Paquete con problema')).toEqual(mapped('exception'));
    expect(answer('correios-br', 'PAR/08', 'Objeto selecionado para fiscalização pela autoridade competente')).toEqual(mapped('customs'));
    expect(answer('passport', null, 'On the way to processing center')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Package is in transit to a Straightship station')).toEqual(mapped('in_transit'));
    expect(answer('ydh', null, '【iMile Example DC Center】Shipment dispatched.')).toEqual(mapped('in_transit'));
  });

  it("answers JS Express's partner legs, SXW Express's Czech, French and Mexican last miles, Shouwu's, Yanwen's, YunExpress's, JETSPEED's and BFE Express's rows, and leaves their notices without a stage", () => {
    expect(answer('js-express', 'DCF', 'Export customs cleared')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Start domestic customs clearance')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Acceptance, Sent To Example Country')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Departed JS Facility, Carrier Tracking Number: ZZ000000000ZZ')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'FFW', 'Unable to access delivery location, delivery failed. Could you please ask the recipient to contact their local phone number:https://example.com/help'))
      .toEqual(mapped('exception'));
    expect(answer('js-express', 'DDE', 'Change of delivery address')).toEqual(gap);
    expect(answer('js-express', 'OIT', '00')).toEqual(gap);
    expect(answer('js-express', 'DSD', '00')).toEqual(mapped('delivered'));
    expect(answer('sxw-express', null, 'Packet has been prepared to be dispatched from Example Depot to Example Branch.')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Packet has been dispatched to branch Example Branch.')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Your parcel has arrived at the depot EXAMPLE CITY. We’re now preparing it for delivery.')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Votre Colissimo est en transit sur nos plateformes logistiques.')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Waybill Generated for ZZZ-0000000')).toEqual(mapped('registered'));
    expect(answer('sxw-express', null, 'Your shipment has arrived at last mile station')).toEqual(mapped('in_transit'));
    expect(answer('sxw-express', null, 'Your parcel will be delivered to your chosen InPost locker. We will send you a collection code when your parcel can be collected'))
      .toEqual(mapped('pending'));
    expect(answer('sxw-express', null, 'Example City, Example Province, CN')).toEqual(gap);
    expect(answer('shouwu', null, 'Arrived at Example Airport')).toEqual(mapped('in_transit'));
    expect(answer('shouwu', null, 'Return to sender')).toEqual(mapped('exception'));
    expect(answer('shouwu', null, 'Delivered.（Shipment returned to sender）')).toEqual(mapped('returned'));
    expect(answer('shouwu', null, 'Parcel has been delivered.(Example secured location)')).toEqual(mapped('delivered'));
    expect(answer('shouwu', null, 'Customs clearance is in progress | Import customs clearance has started.')).toEqual(mapped('customs'));
    expect(answer('yanwen', null, 'Parcel received by UniUni')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'Loaded on Truck:Normal Status')).toEqual(mapped('out_for_delivery'));
    expect(answer('yunexpress', null, 'Shipment has been returned to sender.')).toEqual(mapped('exception'));
    // Canada Post's wait at the post office, which YunExpress relays in capitals.
    expect(answer('yunexpress', null, 'ITEM AVAILABLE FOR PICKUP AT POST OFFICE')).toEqual(mapped('ready_for_pickup'));
    expect(answer('jetspeed', null, 'Example Town,Example County,UNITED KINGDOM,AA1 1AA,Delivered 1 Example Road')).toEqual(mapped('delivered'));
    expect(answer('jetspeed', null, 'Consignment received at the local warehouse in,USA,EX.')).toEqual(mapped('accepted'));
    expect(answer('bfe-express', null, 'AR, El paquete está en el centro de distribución a la espera de ser recogido.')).toEqual(mapped('in_transit'));
  });

  it("answers UBI Smart Parcel's and NZ Post's lines as a provider relays them, a Chinese seller's order rows and Huaya Express's USPS label", () => {
    expect(answer('unknown', null, 'Tracking number allocated to parcel')).toEqual(mapped('registered'));
    expect(answer('unknown', null, 'The sender has allocated a tracking number to your parcel.')).toEqual(mapped('registered'));
    expect(answer('unknown', null, 'Item despatched to transshipment hub')).toEqual(mapped('in_transit'));
    // Poste Italiane's intake and international exchange centre, the end of its sentences in a provider's English.
    expect(answer('unknown', null, 'from one of our operators at the post office')).toEqual(mapped('accepted'));
    expect(answer('unknown', null, 'at the international processing center')).toEqual(mapped('in_transit'));
    expect(answer('serpost', '80', 'ENVÍO LLEGÓ AL PERÚ')).toEqual(mapped('in_transit'));
    expect(answer('whatsship', 'G26', 'Order information has been received.')).toEqual(mapped('registered'));
    expect(answer('whatsship', '950', 'Quick Pick-up')).toEqual(mapped('accepted'));
    expect(answer('whatsship', '77', "Due to the Difference between the Weighing Weight and the Customer's Reporting Weight, Further Processing is Required."))
      .toEqual(gap);
    expect(answer('unknown', null, 'Delivery instructions added')).toEqual(gap);
    expect(answer('unknown', null, 'We have received the authority to leave your parcel without a signature.')).toEqual(gap);
    expect(answer('unknown', null, 'Received Shipment')).toEqual(gap);
    expect(answer('unknown', null, '物流订单已创建')).toEqual(mapped('registered'));
    expect(answer('unknown', null, '订单信息已收到')).toEqual(mapped('registered'));
    expect(answer('huaya-express', null, 'USPS Awaiting Item, Shipping Label Created -> A shipping label has been prepared for your item. '
      + 'A delivery date will be provided when USPS receives the package; contact the shipper or shipping partner with any inquiries.'))
      .toEqual(mapped('registered'));
  });

  it("answers the relayed and own rows Peek found unmapped on 4PX's, Hualei tenants', Orian's and other lines by their own maps", () => {
    // 4PX: DHL's and NZ Post's rows relayed without a code, the partner's warehouse, the hand-back to the sender, a partner's
    // number for the order, and the notices that keep the stage before them.
    expect(answer('four-px', null, 'The shipment is in transit to DHL')).toEqual(mapped('in_transit'));
    for (const wording of ['The instruction data for this shipment have been provided by the sender to DHL electronically.',
      'The instruction data for this shipment have been provided by the sender to DHL electronically']) {
      expect(answer('four-px', null, wording), wording).toEqual(mapped('registered'));
    }
    expect(answer('four-px', null, 'Redel Item has been sent for redelivery')).toEqual(mapped('in_transit'));
    expect(answer('four-px', null, 'Packages have been picked up （包裹已陆续提取）')).toEqual(mapped('in_transit'));
    expect(answer('four-px', 'FPX_D_AAD', 'Delivered to warehouse, waiting to be scanned（已交仓，待扫描）')).toEqual(mapped('in_transit'));
    expect(answer('four-px', 'FPX_C_BTC', 'Return to customers.')).toEqual(mapped('returned'));
    expect(answer('four-px', 'FPX_O_IR', 'Tracking number allocated & order ready')).toEqual(mapped('registered'));
    expect(answer('four-px', 'FPX_I_DRR', 'Customs data processed– Shipment on route to destination country')).toEqual(gap);
    expect(answer('four-px', 'FPX_I_DRR', 'Customs clearance completed')).toEqual(unknown);
    expect(answer('four-px', null, 'Common pracel status')).toEqual(gap);
    expect(answer('four-px', null, 'Cleared customs')).toEqual(mapped('in_transit'));
    // Hualei tenants: CMT's China Post rows, ED Post's receiving point, Feima's processing in a named city, Mayi Yinfu's
    // airport and flight steps whatever day they expect, PWB's Italian partner and SPT's US rows.
    expect(answer('cmt-express', null, '中国邮政已收取邮件')).toEqual(mapped('in_transit'));
    expect(answer('cmt-express', null, '邮件已在完成分拣，准备发出')).toEqual(mapped('in_transit'));
    expect(answer('cmt-express', null, '邮件离开，正在发往')).toEqual(mapped('in_transit'));
    expect(answer('ed-post', 'ARRIVAL', '到达收货点')).toEqual(mapped('accepted'));
    expect(answer('feima', null, 'Processed at Example City')).toEqual(mapped('in_transit'));
    expect(answer('mayiyinfu', null, '航班起飞，预计9号落地The flight has taken off and is expected to land on the 9th.')).toEqual(mapped('in_transit'));
    expect(answer('mayiyinfu', null, '货物已安排航班，预计8号航班The goods have been arranged for shipment. The flight is scheduled for the 8th.'))
      .toEqual(mapped('in_transit'));
    expect(answer('mayiyinfu', null, '货物已抵达机场，等待安排航班中The goods have arrived at the airport and are awaiting the arrangement of flights.'))
      .toEqual(mapped('in_transit'));
    for (const wording of ['Exit customs clearance complete', 'Domestic customs clearance completed', 'Cargo handed over to the airline', 'The flight has taken off']) {
      expect(answer('mayiyinfu', null, wording), wording).toEqual(mapped('in_transit'));
    }
    // The days the booked flight should leave and land are forecasts.
    for (const wording of ['Estimated departure is December 3th', 'Estimated arrival date is January 21st']) expect(answer('mayiyinfu', null, wording), wording).toEqual(gap);
    expect(answer('pwb', null, 'In transito, La spedizione è in transito')).toEqual(mapped('in_transit'));
    expect(answer('sptexp', null, 'Your item customs clearance completed')).toEqual(mapped('in_transit'));
    expect(answer('sptexp', null, 'Your item arrived at US ZZ Example City warehouse')).toEqual(mapped('in_transit'));
    expect(answer('sptexp', null, 'Your item arrived at US warehouse')).toEqual(unknown);
    // ePost Global's own pickup and hand-over to the post.
    expect(answer('epost-global', 'ShipmentPickup', 'Outbound Shipment Pickup')).toEqual(mapped('in_transit'));
    expect(answer('epost-global', 'ShipmentDropoff', 'Tendered to Postal Service')).toEqual(mapped('in_transit'));
    // Orian's event types, whatever their wording.
    expect(answer('orian', '1-309584', 'RSG')).toEqual(mapped('in_transit'));
    expect(answer('orian', '1-309631', 'המשלוח הגיע לישראל')).toEqual(mapped('in_transit'));
    expect(answer('orian', '1-309585', 'המשלוח במרכז המיון של אוריין')).toEqual(mapped('in_transit'));
    // Hainan Airlines Cargo's departure and the arriving station's receipt from the flight.
    for (const code of ['出发', 'DEP(已离港)', 'RCF(已接收货物)']) expect(answer('hainan-airlines-cargo', code, code), code).toEqual(mapped('in_transit'));
    // Z1's copies of DHL's rows in Germany.
    for (const wording of ['The shipment has been processed in the destination parcel center', 'Loaded to movement / tour vehicle']) {
      expect(answer('z1-express', '转运中(尾程单号轨迹内容)', wording), wording).toEqual(mapped('in_transit'));
    }
    // Quick Fort's rows with a place the parser leaves before or within them.
    expect(answer('quick-fort', null, 'Example Town,usa,Order information received by the carrier.')).toEqual(mapped('registered'));
    expect(answer('quick-fort', null, 'Consignment received at the local warehouse in,usa,Example Town.')).toEqual(mapped('accepted'));
    // Takesend's broker and clearance, TSJY's relayed flights, YWE's pickup and failed delivery, Pro Carrier's unloading.
    expect(answer('takesend', null, 'Customs broker picked it up')).toEqual(mapped('in_transit'));
    expect(answer('takesend', null, '03/14已提柜至海外仓，待拆柜')).toEqual(mapped('in_transit'));
    expect(answer('chunghwa-post', 'G', '郵件候領中')).toEqual(mapped('ready_for_pickup'));
    expect(answer('poste-italiane', null, 'da un nostro operatore')).toEqual(mapped('accepted'));
    expect(answer('tuodatong', null, 'Shipment delivered')).toEqual(mapped('delivered'));
    expect(answer('tuodatong', null, 'PHOTO AVAILABLE')).toEqual(gap);
    expect(answer('takesend', null, 'The package has been cleared through customs')).toEqual(mapped('in_transit'));
    expect(answer('tsjy', null, '航班起飞 Flight departed')).toEqual(mapped('in_transit'));
    expect(answer('tsjy', null, '一程航班降落 Confirm the arrival information of the connecting flight.')).toEqual(mapped('in_transit'));
    expect(answer('ywe', '32', 'Parcel picked up by YWE.')).toEqual(mapped('accepted'));
    expect(answer('ywe', '08', 'Parcel delivery abnormal [Example Reason]. Parcel will be returned to the warehouse and then redelivery will be scheduled.'))
      .toEqual(mapped('failed_attempt'));
    expect(answer('pro-carrier', null, 'unloaded from transport')).toEqual(mapped('in_transit'));
    // SkyPostal's hand-over to the last mile, SF's customs inspection and holiday notice, Landmark's pallet for a zone,
    // Maersk's relayed data notice and GFS's rescheduled delivery.
    expect(answer('skypostal', 'DTL', 'DELIVERED TO LAST MILE PROVIDER')).toEqual(mapped('in_transit'));
    expect(answer('sf-express', '15', 'Customs requires inspection, please wait patiently')).toEqual(mapped('customs'));
    expect(answer('sf-express', '77', 'Due to the public holidays, reference transit time of your parcel is expected to be increased. '
      + 'We will transit your parcel as soon as possible. Please wait patiently .Thank you for your understanding')).toEqual(mapped('in_transit'));
    expect(answer('landmark-global', null, 'Grouped when pallet scanned to crossing (EXAMPLE Z1 #8)')).toEqual(mapped('in_transit'));
    expect(answer('maersk-ecommerce', '77531', 'Lastmile Notice: Parcel data updated')).toEqual(gap);
    expect(answer('gfs-express', null, 'Hub operation-Scheduled delivery')).toEqual(mapped('in_transit'));
    expect(answer('gfs-express', null, 'Hub operation-Remote area')).toEqual(mapped('in_transit'));
    expect(answer('gfs-express', null, 'Parcel picked up from Transfer Station')).toEqual(mapped('in_transit'));
    expect(answer('gfs-express', null, 'We are trying to deliver your order, if you have any question, please contact us')).toEqual(mapped('in_transit'));
  });

  it("answers the national carriers' scans Peek recorded unmapped by their own maps, and their notices as gaps", () => {
    for (const [carrier, code, wording, stage] of [
      ['ups', '4K', 'We were unable to dispatch the trailer on time. This may cause a delay.', 'in_transit'],
      ['ups', '2Z', 'We were unable to dispatch the trailer on time. This may cause a delay. / Delivery will be delayed by one business day.', 'in_transit'],
      ['ups', '23', "A railroad mechanical failure has delayed delivery. We're working to deliver your package as soon as possible.", 'in_transit'],
      ['ups', 'CQ', 'A mechanical failure has caused a delay. We will update the delivery date as soon as possible.', 'in_transit'],
      ['ups', 'XV', "Your shipment's international documents are needing commodity classification. If you are the sender, please submit valid documents to resume the transit journey.", 'customs'],
      ['ups', 'KR', 'The receiver does not want the product and refused the delivery.', 'exception'],
      ['ups', '51', 'We tried to deliver the package, but were unable to receive payment. A second attempt will be made the next business day', 'failed_attempt'],
      ['ups', 'OD', 'Loaded on Delivery Vehicle', 'out_for_delivery'],
      ['ups', 'F4', 'DELIVERED', 'delivered'],
      ['correios-br', 'LDI/14', 'Objeto encaminhado para retirada no endereço indicado', 'in_transit'],
      ['correios-br', 'BDI/39', 'Objeto não entregue', 'failed_attempt'],
      ['correios-br', 'BDR/70', 'Objeto entregue ao destinatário', 'delivered'],
      ['correios-br', 'BDE/46', 'Tentativa de entrega não efetuada', 'failed_attempt'],
      ['correios-br', 'BDI/26', 'Objeto não entregue - prazo de retirada encerrado', 'exception'],
      ['hermes-de', 'DELIVERY_FAILED_MISROUTED', 'Das Gepäck wurde leider fehlgeleitet, wir bringen sie bereits wieder auf den richtigen Weg. Leider verzögert sich dadurch die Zustellung.', 'in_transit'],
      ['hermes-de', 'INTERNATIONAL_DELIVERED_SAFEPLACE', 'Die Sendung wurde an einem Ablageort zugestellt.', 'delivered'],
      ['allegro-one', null, 'Uncollected parcel returned back to the sender', 'returned'],
      ['bh-posta', null, 'Record item customs information (Inb)', 'customs'],
      ['oca', null, 'Pendiente de Ingreso a OCA', 'registered'],
      ['oca', null, 'Admitido en OCA', 'accepted'],
      ['oca', null, 'Estado de Visita ONLINE (NO Entregado) (No Visitado)', 'failed_attempt'],
      ['poste-italiane', null, 'Consegnata', 'delivered'],
      ['seur', 'LI577', 'EN BREVE PODRÁS RECOGER TU ENVÍO. RECIBIRÁS UNA NOTIFICACIÓN CON LOS DETALLES', 'in_transit'],
      ['seur', 'LI507', 'EL ENVÍO NO SE HA ENTREGADO PORQUE LA DIRECCIÓN DE ENTREGA ESTÁ INCOMPLETA.', 'failed_attempt'],
      ['ukrposhta', '31300', "Redirected to Branch at Recipient's Request", 'in_transit'],
      ['correos-spain', 'ZPUDO00V', 'Depositado para admisión', 'accepted'],
      ['chronopost', 'N', 'Colis refusé par le destinataire en point de retrait', 'exception'],
      ['brt', null, 'RE-ROUTED', 'in_transit'],
      ['spx-br', 'SOC_Pickup_Onhold', 'Coleta do pacote em espera. Motivo:[Motivo sintético]', 'registered'],
      ['dpd-uk', null, "We're preparing to return your parcel to the sender", 'exception'],
      ['dpd-fr', null, 'Votre colis dépasse les dimensions maximales autorisées, il poursuit son acheminement', 'in_transit'],
      ['mandae', null, 'Encomenda em análise fiscal', 'in_transit'],
      // A copy of GLS France's event without its code, by the description the adapter gave it.
      ['gls-fr', null, 'ParcelShop delivery unsuccessful', 'failed_attempt'],
      ['posta-srbije', 'ZD', 'In charge of home delivery', 'out_for_delivery'],
    ] as const) expect(answer(carrier, code, wording), `${carrier} ${code}`).toEqual(mapped(stage));
    for (const [carrier, code, wording] of [
      // A government agency's hold or release under one code, read by the shared rules.
      ['ups', '1U', 'Your package has been released by the government agency and is on the way.'],
      ['hermes-de', 'EDL_BOOKED_NEW_ADDRESS', 'Für die Lieferung wurde die Zustellung an eine Wunschadresse gebucht. Das Gepäck wird dorthin umgeleitet.'],
      ['nz-post', '203', 'Authority to Leave Parcel'],
      ['poste-italiane', null, "Per circostanze indipendenti dall'operatività di Poste Italiane si stanno registrando rallentamenti nella gestione di alcune spedizioni."],
      ['ptt', null, 'Depodan Gönderi Çıkartıldı'],
      // DPD Poland's notice, as the German lookup relays it.
      ['dpd-de', null, 'Sent notification'],
    ] as const) expect(answer(carrier, code, wording), `${carrier} ${code}`).toEqual(gap);
    // A delay GLS France's codes give two stages stays unread without its code.
    expect(answer('gls-fr', null, 'Delivery delayed')).toEqual(unknown);
  });

  it('answers the wording universal providers relay for Hermes, Cainiao, DHL Express, FedEx, DTDC, China Post and a forwarder, and leaves the rest open with a reason', () => {
    for (const [code, wording, stage] of [
      [null, 'Das Gepäck wurde vom Absender im PaketShop EXAMPLE SHOP, Example Street 1, 00000 Example City abgegeben', 'accepted'],
      [null, 'Das Gepäck wurde von Hermes aus dem PaketShop abgeholt', 'accepted'],
      [null, 'Das Gepäck wurde in Example City (Example District) für den Weiterversand vorbereitet', 'in_transit'],
      [null, "We're inspecting your order", 'customs'],
      [null, 'Shipment is scheduled for delivery', 'in_transit'],
      [null, 'International shipment release', 'in_transit'],
      [null, 'At Processing Centre', 'in_transit'],
      [null, 'Quick Pick-up', 'accepted'],
      [null, '离开口岸', 'in_transit'],
      // A leg between stops that 17TRACK files under the delivery round's code.
      ['OutForDelivery_Other', 'Send it to the next stop', 'in_transit'],
    ] as const) expect(answer('unknown', code, wording), wording).toEqual(mapped(stage));
    for (const wording of ['Received by carrier', 'Import cancelled', 'Import terminated',
      'Für die Lieferung wurde die Zustellung an eine Wunschadresse gebucht. Das Gepäck wird dorthin umgeleitet']) {
      expect(answer('unknown', null, wording), wording).toEqual(gap);
    }
    // The receipt's stage depends on the scans before it, so the note does not keep the stage before it.
    expect(universal.gaps.find((entry) => entry.wording === 'received by carrier')?.note).not.toMatch(/keeps? the stage/);
  });

  it("answers the rows a provider relayed without a stage on Shenshijie's, Paquetexpress's, USPS's, Deutsche Post's, DHL eCommerce's and an ocean line's parcels", () => {
    for (const [wording, stage] of [
      ['The Hong Kong processing center has received the shipment Hong Kong', 'accepted'],
      ['The airline accepts Hong Kong', 'in_transit'],
      ['Export customs / released Hong Kong', 'in_transit'],
      ['Recolección Planeada', 'registered'],
      ['Recolección Realizada A EJEMPLO SA DE CV', 'accepted'],
      ['Confirmación De Recolección En Almacen', 'accepted'],
      ['Recibida En Sucursal destino', 'in_transit'],
      ['Recibida En Sucursal de Transbordo', 'in_transit'],
      ['Sender goods issue', 'registered'],
      ['Goods issue at sender.', 'registered'],
      ['Entrance to the LogoiX distribution center, in progress', 'accepted'],
      ['Exit distribution center LogoiX', 'in_transit'],
      ['Hold item at Post Office of Exchange (Inb)', 'in_transit'],
      ['Deliver item (Inb)', 'delivered'],
      ['Der Absender hat die Einlieferung dieser Sendung am 01.02.2030 bei der Deutschen Post angekündigt', 'registered'],
      ['Carrier label generated via Example', 'registered'],
      ['Received by USPS', 'accepted'],
      ['ENROUTE', 'in_transit'],
      ['PACKAGE SCREENED SUCCESSFULLY', 'in_transit'],
      ['RETURNED TO CUSTOMER', 'returned'],
      ['Returned to customer [parcels strapped]', 'returned'],
      ['Empty to Shipper. Load status: EMPTY', 'registered'],
      ['Export received at CY. Load status: LADEN', 'accepted'],
      ['Load on vessel (Voyage: XX000A)', 'in_transit'],
      ['Full Transshipment Discharged. Vessel: EXAMPLE STAR II. Voyage: XX000A', 'in_transit'],
      ['Unload from vessel (Voyage: XX000A)', 'in_transit'],
    ] as const) expect(answer('unknown', null, normalizeStatusWording(wording)), wording).toEqual(mapped(stage));
    // A bare pickup can be the sender's collection, a recipient's or a container's: the wording alone does not say which.
    expect(answer('unknown', null, 'pickup')).toEqual(gap);
  });

  it("answers the posts' and partners' rows CMT Express, Onlog, Shiprocket, JS Express, AliExpress, JETSPEED, SingPost, YunExpress, Take Send, YDH and ECMS relay, and PostNL's intake check", () => {
    for (const [carrier, code, wording, stage] of [
      ['cmt-express', null, '邮件到达【示例国际互换局】', 'in_transit'],
      ['onlog-express', null, 'TRANSFERIDO PARA CENTRO DE DISTRIBUIÇÃO', 'accepted'],
      ['shiprocket', null, 'Picked Up', 'accepted'],
      ['shiprocket', null, 'Dispatched', 'in_transit'],
      ['js-express', 'OCP', 'Cleanrance agency picked', 'in_transit'],
      ['js-express', 'OIT', 'Arrived at destination', 'in_transit'],
      ['js-express', 'OIT', 'Arrived at destination country', 'in_transit'],
      ['js-express', 'OIT', 'Arrived at the sorting center', 'in_transit'],
      ['js-express', 'OIT', 'Departed from the sorting center', 'in_transit'],
      ['js-express', 'OIT', 'Arrived at the local depot', 'in_transit'],
      // The courier's arrival in the recipient's region and its preparation for delivery follow the depot's departure.
      ['js-express', 'OIT', 'Departed from the local depot', 'in_transit'],
      ['js-express', 'DCF', 'Custom clearance completed', 'in_transit'],
      ['js-express', 'DCF', 'Handover to local carrier', 'in_transit'],
      // iMile's run that never reached the parcel: no door was tried.
      ['js-express', 'DDE', 'Route not completed', 'in_transit'],
      ['aliexpress', 'LM_DELIVERY_OUTBOUND', 'Last Mile Station Outbound', 'in_transit'],
      ['jetspeed', null, 'Customs clearance pending: required paperwork not received.', 'customs'],
      ['jetspeed', null, 'Clearance issue: Documents required by customs are incomplete.', 'customs'],
      ['jetspeed', null, 'Example Town,00000 Out for Delivery', 'out_for_delivery'],
      ['jetspeed', null, 'Example Town,EXA,00000,Delivered 1 Example Road', 'delivered'],
      ['singapore-post', 'DI', 'Released from Custom', 'in_transit'],
      ['yunexpress', null, 'Arrived at the sorting center', 'in_transit'],
      ['takesend', null, 'The package has been transferred to the service provider', 'in_transit'],
      ['takesend', null, 'Processing at Designated Facility', 'in_transit'],
      ['ydh', null, '【Example Center】Arrived.', 'in_transit'],
      ['ecms-express', 'S00A00004', 'Airport ground delay: airline congestion / pallet breakdown / split delivery', 'in_transit'],
      ['ecms-express', 'S00A00025', 'Carrier pickup delay: carrier overflow / backlog', 'in_transit'],
      ['spring-gds', null, 'Shipment checked. Additional payment completed', 'accepted'],
      ['unknown', null, 'Shipment checked. Additional payment completed', 'accepted'],
    ] as const) expect(answer(carrier, code, wording), `${carrier} ${wording}`).toEqual(mapped(stage));
    // YDH reads iMile's sentences only after a centre's name in 【】.
    expect(answer('ydh', null, 'Arrived.')).toEqual(unknown);
  });

  it("answers GOFO's station, round and delivery on SXW Express, J&T Mexico's English rows on HuaHan, iMile's unfinished run on Komon Express and Shouwu's destination facility", () => {
    for (const [carrier, code, wording, stage] of [
      ['sxw-express', null, 'Arrived at GOFO Delivery Station', 'in_transit'],
      ['sxw-express', null, 'Out for Delivery', 'out_for_delivery'],
      // GOFO's support contact after where it left the parcel, whole or cut short.
      ['sxw-express', null, 'Delivered, Front Door. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000 or support@example.com', 'delivered'],
      ['sxw-express', null, 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-', 'delivered'],
      ['huahan', 'ND', 'Shipped, 【Example Town】Arrival【EXAMPLE.SC】', 'in_transit'],
      ['huahan', 'ND', 'Shipped, 【Example Town】Departed【EXAMPLE.SC】Shipped for【Example Site.pdv】', 'in_transit'],
      ['huahan', 'IA', 'Delivery, 【Example Town】【Example Site.pdv】J&T courier Example.Courier Delivering，If there is any excption or complaint, please contact the network: 0000000000', 'out_for_delivery'],
      ['komon-express', null, 'Delivery, Route not completed', 'in_transit'],
      ['shouwu', null, 'Arrival at Destination Facility', 'in_transit'],
      ['huahan', null, 'Carrier received the shipment', 'in_transit'],
      ['shouwu', null, 'The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.', 'in_transit'],
      ['stone3pl', '1', 'Your order is being processed in the warehouse', 'registered'],
      ['dayone', null, 'Departed from facility', 'in_transit'],
      ['dayone', null, 'Delivered to local carrier', 'in_transit'],
      ['epost-global', '32', 'The item is at the local sorting centre', 'in_transit'],
      ['royal-mail', 'EVHOI', 'Item Leaving the UK', 'in_transit'],
      ['yunexpress', null, '輸送中', 'in_transit'],
      ['yunexpress', null, 'Departed from the sorting center', 'in_transit'],
      ['whatsship', 'G21', 'Operation Center Check-in', 'in_transit'],
      ['sxw-express', null, 'Parcel Infomation Received', 'registered'],
      ['sxw-express', null, 'Shipment Processed', 'in_transit'],
      ['sxw-express', null, 'Depart From Local Facility', 'in_transit'],
      ['sxw-express', null, 'Arrived Export Airport', 'in_transit'],
      ['singapore-post', 'RO', 'Receive item at delivery office (Country: XX)', 'in_transit'],
      ['landmark-global', null, 'Sorted with notification', 'in_transit'],
      ['sptexp', null, 'Loaded on Vehicle', 'in_transit'],
      ['sptexp', null, 'Departed GOFO Regional Hub', 'in_transit'],
    ] as const) expect(answer(carrier, code, wording), `${carrier} ${wording}`).toEqual(mapped(stage));
    // A delivery to the sender is no delivery: only GOFO's support line makes the place before it a delivery.
    expect(answer('sxw-express', null, 'Delivered, to original sender.')).toEqual(unknown);
  });

  it("answers Paxel by the wording its parser keeps, not by its help page's stages", () => {
    expect(answer('paxel', null, 'Paketmu telah berhasil diantar oleh Hero')).toEqual(mapped('delivered'));
    expect(answer('paxel', null, 'Hero akan mengantar paketmu!')).toEqual(mapped('pending'));
    expect(answer('paxel', null, 'Tracking update')).toEqual(unknown);
    expect(answer('paxel', null, 'Berada di kota transit')).toEqual(unknown);
  });

  it("answers Fastway's signature as a delivery only with the delivered wording", () => {
    expect(answer('fastway-za', 'YES', 'Your parcel has been delivered and signed for.')).toEqual(mapped('delivered'));
    expect(answer('fastway-za', 'YES', 'Signature obtained')).toEqual(gap);
  });

  // Maps declared in a module that loads parser packages, Playwright or Node's own modules, which the app's browser
  // entry cannot load: each waits for its map to move into a status module.
  const UNLOADABLE = ['esbjerg-gods', 'express-one-me', 'fast-est', 'feihu-logistics', 'highlight-express', 'janco-express', 'jinlian-international', 'movicarga', 'posta-panduri', 'wpx'];

  it("answers the rows Peek found unmapped on JRT's Canada Post leg, JS Express's bonded warehouse and Australia Post leg, Lingdong's destination clearance, DHLink's, Correos', SEUR's, SF Express's, UPS's and YunExpress's by their own maps", () => {
    expect(answer('jrt', null, 'EXPECTED DELIVERY DATE UPDATED')).toEqual(gap);
    expect(answer('jrt', null, 'SHIPPING INFORMATION RECEIVED')).toEqual(mapped('registered'));
    expect(answer('jrt', null, 'Electronic information submitted by shipper')).toEqual(mapped('registered'));
    expect(answer('jrt', null, 'Shipment picked up by Canada Post')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'Warehousing in the Customs supervision warehouse')).toEqual(mapped('customs'));
    expect(answer('js-express', 'OIT', 'TRANSFERRED')).toEqual(mapped('in_transit'));
    expect(answer('js-express', 'OIT', 'PROCESSED THROUGH AUSTRALIA POST FACILITY')).toEqual(mapped('in_transit'));
    expect(answer('lingdong', null, 'XYZ, Customs clearance agent received the shipment in destnation country.')).toEqual(mapped('customs'));
    expect(answer('lingdong', null, 'Released from customs: customs cleared.')).toEqual(mapped('in_transit'));
    expect(answer('lingdong', null, 'Delivered, Left with Individual -> Your item was delivered to an individual at the address.')).toEqual(mapped('delivered'));
    expect(answer('lingdong', null, 'In transit，Cargo is loaded and shipped to the carrier.')).toEqual(mapped('in_transit'));
    expect(answer('dhlink', null, 'Customs clearance in progress')).toEqual(mapped('customs'));
    expect(answer('correos-spain', 'B220000V', 'En tramitación aduanera')).toEqual(mapped('customs'));
    expect(answer('seur', 'LI876', 'EL ENVÍO CONTINÚA EN TRÁNSITO TRAS UN RETRASO PROVOCANDO UNA POSIBLE DEMORA EN LA ENTREGA.')).toEqual(mapped('in_transit'));
    expect(answer('sf-express', '33', "The receiver could not be reached. We're trying to contact the receiver for delivery again.")).toEqual(mapped('failed_attempt'));
    expect(answer('ups', '72', 'The package will be held until all packages associated with this shipment have arrived.')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'International connecting flight departure delay')).toEqual(mapped('in_transit'));
    expect(answer('yunexpress', null, 'Reminder to Schedule Redelivery of your item')).toEqual(gap);
  });

  it('registers every carrier that declares one, in its status module or another', async () => {
    const found: string[] = [];
    for (const carrier of readdirSync(carriers).sort()) {
      const files = readdirSync(path.join(carriers, carrier)).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
      const declaring = files.includes('status.ts') ? ['status.ts'] : files
        .filter((file) => /^export const statusMap\b/m.test(readFileSync(path.join(carriers, carrier, file), 'utf8')));
      expect(declaring.length, carrier).toBeLessThanOrEqual(1);
      if (!declaring.length) continue;
      const module = await import(path.join(carriers, carrier, declaring[0]!)) as { statusMap?: CarrierStatusMap };
      if (module.statusMap && !UNLOADABLE.includes(carrier)) {
        found.push(carrier);
        expect(STATUS_MAPS[carrier], carrier).toBe(module.statusMap);
      }
    }
    expect(found).toEqual(Object.keys(STATUS_MAPS).sort());
    for (const carrier of UNLOADABLE) expect(STATUS_MAPS[carrier], carrier).toBeUndefined();
  });

  it.each(declared)('%s keys its gaps as the app does, and stages none of them', (_carrier, map) => {
    const keys = map.gaps.map(({ code, wording }) => JSON.stringify([code ?? null, wording ?? null]));
    expect(new Set(keys).size).toBe(keys.length);
    for (const { code, wording, note } of map.gaps) {
      expect(code !== undefined || wording !== undefined).toBe(true);
      expect(code === undefined || (code.length >= 1 && code.length <= 100)).toBe(true);
      if (wording !== undefined) expect(normalizeStatusWording(wording)).toBe(wording);
      expect(note.length >= 1 && note.length <= 500).toBe(true);
      expect(map.stage(code ?? null, wording ?? 'synthetic wording')).toBeUndefined();
    }
  });
});
