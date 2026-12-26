import { describe, expect, it } from 'vitest';
import { UniversalTracker } from '../../providers/universal.js';
import { sameInstantIdentityPolicy } from '../catalog/eventIdentity.js';
import { normalizeCarrierResult } from './index.js';
import { plainWords, scanWords } from './plainWords.js';

const ARRIVED = 'The shipment has arrived in the destination country/destination area.';
const FAREWELL = 'The journey of the parcel from the Sender to the Recipient has ended, but it does not have to mean the end of our acquaintance:) '
  + 'If you like InPost, visit our fanpage on Facebook. Thank you!';

describe('plainWords', () => {
  it.each([
    ['Delivered (Any questions? Please <a href="https://post.example/contact">contact us</a>)', 'Delivered (Any questions? Please contact us)'],
    ['Label created.<br><br> We will update you', 'Label created. We will update you'],
    ['Die Sendung ist unterwegs zur Zustellung.Bei Problemen rufen Sie bitte unsere Hotline an 0000000', 'Die Sendung ist unterwegs zur Zustellung. Bei Problemen rufen Sie bitte unsere Hotline an 0000000'],
    ['Expected flight on November 9st', 'Expected flight on November 9th'],
    ['Flight of the 13rd, landing on the 21th', 'Flight of the 13th, landing on the 21st'],
    ['Receive item at office of exchange (Inb)', 'Receive item at office of exchange (inbound)'],
    ['Send item abroad (Otb)', 'Send item abroad (outbound)'],
    ['Le colis est en chemin vers le/la point relais', 'Le colis est en chemin vers le point relais'],
    ['Le colis est en chemin vers le/la consigne', 'Le colis est en chemin vers la consigne'],
    ['Left with<BR/>a neighbour', 'Left with a neighbour'],
    ['<p>Handed over</p><p>Example Town</p>', 'Handed over Example Town'],
    ["<b><a href='/Contact?id=1'>CARD LEFT</a></b>", 'CARD LEFT'],
    ['<B>Held</B> at the depot', 'Held at the depot'],
    ['Held. See <a href="https://post.example/a-link-cut-by-the-fe', 'Held. See'],
    ['&lt;b&gt;Held&lt;/b&gt;', 'Held'],
    ['Departed USPS Facility -&gt; Your item departed', 'Departed USPS Facility -> Your item departed'],
    ['J&amp;T courier', 'J&T courier'],
    ['Export cleared & released. 2026-11-08 14:34:00', 'Export cleared & released.'],
    ['Arrived at customs clearance. 2026-11-16 23:23:00', 'Arrived at customs clearance.'],
    ['Shipment is out for Delivery 2026-12-01 09:50:55', 'Shipment is out for Delivery'],
    ['Pick up done on 2026-12-01 09:50:55', 'Pick up done'],
    ['Customs released,Awaiting departure on flight of the 21th', 'Customs released, Awaiting departure on flight of the 21st'],
    ['Estimated arrival date is December 3th', 'Estimated arrival date is December 3rd'],
    ['Flight scheduled for November 11th, the 12th or the 13th', 'Flight scheduled for November 11th, the 12th or the 13th'],
    ['Origin port warehouse receive，Flight Schedule ETD【】2030-01-02 04:05:13, ETA【AMS】2030-01-03 06:08:36.',
      'Origin port warehouse receive，Flight Schedule ETD 2030-01-02 04:05:13, ETA【AMS】2030-01-03 06:08:36.'],
    ['On its way between SAMPLE (EX) and SAMPLE (EX)', 'On its way within SAMPLE (EX)'],
    ['Manifestado,Ya tenemos todos los detalles de tu envío.', 'Manifestado. Ya tenemos todos los detalles de tu envío.'],
    ['Reparto fallido,Lo sentimos.No hemos podido realizar la entrega de tu envío.', 'Reparto fallido. Lo sentimos. No hemos podido realizar la entrega de tu envío.'],
    ['Pendiente de recepción en CTT Express,Ya tenemos todos los detalles de tu envío.Te lo entregaremos muy pronto.',
      'Pendiente de recepción en CTT Express. Ya tenemos todos los detalles de tu envío. Te lo entregaremos muy pronto.'],
    ['The item is in sorting,Items are usually sorted 1–2 times.', 'The item is in sorting. Items are usually sorted 1–2 times.'],
    ['We&#39;re sorry, it&#x2019;s late&nbsp;today', "We're sorry, it’s late today"],
    ['En tr&aacute;nsito a Logro&ntilde;o, &Aacute;rea 2', 'En tránsito a Logroño, Área 2'],
    [`${ARRIVED} (homepage / online shipment tracking: <a href='https://post.example/?id=1' class='arrowlink' target='_blank'><span class='arrow'>https://post.example/?id=1</span></a>)`, ARRIVED],
    [`${ARRIVED} (Homepage / online shipment tracking: https://post.example/?id=1 )`, ARRIVED],
    [`${ARRIVED} (Homepage / online shipment tracking: )`, ARRIVED],
    ['Your shipment will be delivered by our logistics partner CTT. You can check the delivery status here:', 'Your shipment will be delivered by our logistics partner CTT.'],
    // DHL's own page links these words; what its feed gives, and its copies, have no link.
    ['The aircraft has landed at the airport. Please find more information here.', 'The aircraft has landed at the airport.'],
    ['The shipment cannot be delivered in the destination country /region .Please find more information here.', 'The shipment cannot be delivered in the destination country /region'],
    ['The shipment has departed on flight %XX1234%. Please find more information here.', 'The shipment has departed on flight XX1234.'],
    // A copy of the words in brackets, whole or cut short.
    ['Out for Delivery(中文:Out for Delivery)', 'Out for Delivery'],
    ['Arrived at the sorting center (中文：到达分拨中', 'Arrived at the sorting center'],
    // Names in 【】 within a sentence in Latin letters, and those a line opens its words with, which its map reads.
    ['The shipment has departed from 【Example Distribution Center】 ,has been sent to 【示例转运中心】',
      'The shipment has departed from Example Distribution Center, has been sent to 示例转运中心'],
    ['The shipment is on the flight from【Anchorage】to【Los Angeles】.', 'The shipment is on the flight from Anchorage to Los Angeles.'],
    ['Sua remessa foi enviada para【EXEMPLO 013】, operador 【E****O】.', 'Sua remessa foi enviada para EXEMPLO 013, operador E****O.'],
    ['En tránsito (Tu envío ha salido de【HQ-MEX】con destino a【CD-Mexico】)', 'En tránsito (Tu envío ha salido de HQ-MEX con destino a CD-Mexico)'],
    ['【Example Town】Die Sendung ist bei【Example HUB】 angekommen.', '【Example Town】Die Sendung ist bei【Example HUB】 angekommen.'],
    ['快件已到达【Example Center】', '快件已到达【Example Center】'],
    // InPost's title ahead of its sentence, and a delivery's English after its Chinese.
    ['On the road., Your parcel is on its way to the next intermediate hub.', 'On the road. Your parcel is on its way to the next intermediate hub.'],
    ['已妥投【GB EXAMPLE TOWN DELIVERED】', '已妥投【GB EXAMPLE TOWN】'],
    // What airports, forwarders and couriers write for themselves.
    ['MAWB Received', "The flight's air waybill has been received"],
    ['Your parcel has expected to take off at 2030-01-02 04:05:00', 'Your parcel is expected to take off at 2030-01-02 04:05:00'],
    ['TASK ASSIGNED (Toronto)', 'Delivery task assigned (Toronto)'],
    ['【01】Dispatch task assigned to DA.', '【01】Dispatch task assigned to DA.'],
    // Clauses with nothing in them.
    ['Delivered by Mailbox, PIN: No, Door NO: -.', 'Delivered by Mailbox.'],
    ['Consegnato, Numero civico: -.', 'Consegnato.'],
    ['Delivered, Receiver Type:【】.', 'Delivered'],
    ['【Example DS】Parcel shipped to【】.', '【Example DS】Parcel shipped.'],
    ["Your parcel's self-pickup failed. If you have any questions, please contact 【】.", "Your parcel's self-pickup failed."],
    ['起运港已收货，预计<2030-01-02 04:05:13>起飞，预计<2030-01-03 06:08:36>到达【】', '起运港已收货，预计<2030-01-02 04:05:13>起飞，预计<2030-01-03 06:08:36>到达'],
    ['Sorting failed []', 'Sorting failed'],
    ['Sorting failed [4][分拣机欠费拦截]', 'Sorting failed'],
    ['The parcel has been delivered to 【】. Please collect your parcel promptly at 【】 using your pickup code. If you have any questions, please contact the pickup point at 【】.',
      'Please collect your parcel promptly using your pickup code.'],
    ['Entregado (¡Envío entregado! La persona que recibió el envío【】.?Si requieres mayor información, contáctanos)',
      'Entregado (¡Envío entregado! Si requieres mayor información, contáctanos)'],
    ['【Villa Tres】¡Envío entregado! La persona que recibió el envío【】.', '【Villa Tres】¡Envío entregado!'],
    // Sagawa's arrow ahead of a step, a quote doubled for a database and the mark of a footnote.
    ['⇒配達完了', '配達完了'], ['↓輸送中', '輸送中'], ["En cours de préparation par l''expéditeur.", "En cours de préparation par l'expéditeur."],
    ['Delivery Rescheduled for 01/02/2030 *', 'Delivery Rescheduled for 01/02/2030'], ['*** CANCELADO ***', '*** CANCELADO ***'],
    // A character lost after the month.
    ['Flight ETD Dec? 10.', 'Flight ETD Dec 10.'],
    ['The flight has departed Dec? 3.', 'The flight has departed Dec 3.'],
    // GOFO's support line, whole, cut short or without its telephone.
    ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000 or support@example.com', 'Delivered, Door/Yard.'],
    ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-', 'Delivered, Door/Yard.'],
    ['Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at + - ', 'Delivered, Door/Yard.'],
    ['Delivery Exception, Business Closed. For Delivery Issues & Tracking Support, Contact GOFO', 'Delivery Exception, Business Closed.'],
    // Its line in Europe, with its site.
    ['Delivered by Mailbox. If you have any questions, please contact GOFO FR（www.gofo.com/fr）', 'Delivered by Mailbox.'],
    ['Delivered at the delivery address. If you have any questions, please contact GOFO（www.gofo.com/nl).', 'Delivered at the delivery address.'],
    // InPost's farewell.
    [`Delivered., ${FAREWELL}`, 'Delivered.'],
    [`Delivered. ${FAREWELL} Locker【XXX01M】`, 'Delivered. Locker【XXX01M】'],
    // The number of a list ahead of a center.
    ['Su paquete ha llegado a 1) Example Center', 'Su paquete ha llegado a Example Center'],
    ['【1) Example Center】Parcel shipped to【SAMPLE 4】.', '【Example Center】Parcel shipped to【SAMPLE 4】.'],
    // Sentences whose office is missing.
    ['Due to be delivered today by', 'Due to be delivered today'],
    ['Delivered by', 'Delivered'],
    ['Accepted at', 'Accepted'],
    ['Delivered on', 'Delivered'],
    ['Arrival to', 'Arrival'],
    ['In Transit - Shipment is forwarded to', 'In Transit - Shipment is forwarded'],
    ['Parcel received by in XXX01.', 'Parcel received in XXX01.'],
    ['Tu paquete fue recibido por en: SAMPLE CENTRE', 'Tu paquete fue recibido en: SAMPLE CENTRE'],
    // China Post's labels with their English where the place stands.
    ['邮件到达处理中心【GB Arriyal at Processin】', '邮件到达处理中心【GB】'], ['邮件离开处理中心【GB Departure from Proc】', '邮件离开处理中心【GB】'],
    ['邮件到达处理中心【Arrival at Processing Center】', '邮件到达处理中心'], ['目的国清关完成【Import Customs Clearance Completed】', '目的国清关完成'],
    ['出口清关完成【Customs Clearance Completed【深圳】】', '出口清关完成【深圳】'],
    // iMile's delivery station, and NZ Post's event codes, in the lines that copy them.
    ['【Sample 01】 back to ds.', '【Sample 01】 Back at the delivery station.'],
    ['Back To DS.', 'Back at the delivery station.'],
    ['Hldfr8 item has been held in the depot. please contact your local branch', 'Item has been held in the depot. please contact your local branch'],
    ['Redel Item has been sent for redelivery', 'Item has been sent for redelivery'],
    // A wording given twice, sentences without a space between, and marks of the page.
    ['In transit. In transit', 'In transit'], ['Delivered, DELIVERED', 'Delivered'],
    ['Departed from pro carrier hub. Departed from hub', 'Departed from pro carrier hub'],
    ['Echec de tentative de livraison (Inb). Raison : Paiement des fraisMesure : Envoi gardé, le destinataire a été avisé',
      'Echec de tentative de livraison (Inb). Raison : Paiement des frais. Mesure : Envoi gardé, le destinataire a été avisé'],
    ['EN PROCESO DE IMPORTACIÓN (*)', 'EN PROCESO DE IMPORTACIÓN'], ['Flight arrival[Local time]', 'Flight arrival'],
    ['begin cleance', 'Customs clearance started'],
    // ePost Global's hand-over names the partner, not the lane.
    ['In transit to RM48 DDP tracking #: XX000000005GB', 'In transit to Royal Mail, tracking number XX000000005GB'],
    ['In transit to DPD EU Normal tracking#: 09990000000001', 'In transit to DPD, tracking number 09990000000001'],
    ['In transit via Post NL PACKTRACKED DIRECT tracking #:  LX000000005NL', 'In transit via PostNL, tracking number LX000000005NL'],
    ['In transit to USPS tracking #: 0000', 'In transit to USPS, tracking number 0000'], ['In transit to Italy tracking #:', 'In transit to Italy tracking #:'],
    ['Parcel received by ABC01.', 'Parcel received by Transit Facility.'],
    ['Parcel received by in ABC01.', 'Parcel received in ABC01.'],
    // Ekart's label ahead of a round's outcome, and its mark of a return.
    ['Unsuccessful Undelivered. (Rescheduled to: 2026-01-04)', 'Not delivered. (Rescheduled to: 2026-01-04)'],
    ['Unsuccessful Unable to attempt delivery due to operational issues', 'Unable to attempt delivery due to operational issues'],
    ['Unsuccessful Delivery attempt failed(No response from customer)', 'Delivery attempt failed(No response from customer)'],
    ['Marked RTO: ORDER_REJECT', 'Return to the seller: order refused'],
    // Partners' keys beside their words, a heading only iMile's staff reads, an empty field and a system in a station's place.
    ['Delivered,handed_to_customer', 'Delivered, handed to customer'], ['Delivered,pod_upload', 'Delivered, proof of delivery uploaded'],
    ['WA-Incorrect Postal Code', 'Incorrect Postal Code'], ['DI-Código Postal Incorrecto', 'Código Postal Incorrecto'],
    ['The parcel has been picked up from Buffalo. Site: NULL', 'The parcel has been picked up from Buffalo.'],
    ['WEB API STATION Δημιουργία ΣΥ.ΔΕ.ΤΑ.', 'Δημιουργία ΣΥ.ΔΕ.ΤΑ.'],
    // What an empty field leaves at the end.
    ['Arrived at the designated destination,', 'Arrived at the designated destination'],
    ['Delivered .', 'Delivered.'],
    ['Die Sendung ist im HUB eingetroffen.,', 'Die Sendung ist im HUB eingetroffen.'],
    ['Your parcel is out for delivery. , .', 'Your parcel is out for delivery.'],
    ['The shipment is in the office of Example Town . .', 'The shipment is in the office of Example Town.'],
    // A page the words announce without its address.
    ['A letter with your customs information is on its way to you. For further information on customs clearance, please go to .',
      'A letter with your customs information is on its way to you.'],
    // GOFO's German sentences about its hotline, without the number.
    ['Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist 【Haustür】 . Bei Problemen oder Beschwerden wenden Sie sich bitte an unsere Kundenservice-Hotline unter .',
      'Ihr Paket wurde erfolgreich zugestellt. Die Zustellart ist Haustür.'],
    ['Die Sendung von 【C.XXX000】 in 【Example Town】 ist unterwegs zur Zustellung.Bei Problemen oder Beschwerden rufen Sie bitte unsere Hotline an',
      'Die Sendung von 【C.XXX000】 in 【Example Town】 ist unterwegs zur Zustellung.'],
    // Forwarders' word-for-word English for a flight and its cargo, and a day out of its place.
    ['Parcel is leaving Airport, Parcel Leaving Port', 'Parcel is leaving the airport'],
    ['Dismantling and picking up goods in progress.', 'The cargo is being unloaded and picked up.'],
    ['Destination port airline dismantling board', 'The airline is unloading the cargo at the destination airport'],
    ['The flight is expected to 12.24 land', 'The flight is expected to land on 12.24'],
    ['The flight has departed, expected to land at 11', 'The flight has departed, expected to land on the 11th'],
    ['The goods have been arranged on a flight, expected to be Flight 22', 'The goods are booked on a flight expected on the 22nd'],
    ['The plane has landed and the boarding process is underway.', 'The flight has landed and its cargo is being unloaded.'],
    ['The package is urrently undergoing customs clearance', 'The package is currently undergoing customs clearance'],
    ['Pre-alerted shipment enriched by PostNL management.', "PostNL has the shipment's data."],
    // Letters wrong or cut off.
    ['Cleanrance agency picked', 'Collected by the customs agent'],
    ['ustoms Clearance in Progress', 'Customs clearance in progress'],
    // JD's sentences without the places a provider cuts, and its masked telephones.
    ['您的快件已离开的路上', '您的快件已离开'],
    ['您的生鲜快件已离开的路上', '您的生鲜快件已离开'],
    ['您的快件已送达至', '您的快件已送达'],
    ['您的快件已由揽收完成', '您的快件已揽收完成'],
    ['正在长途运输中，当前位于123KM。', '正在长途运输中，距离下一站123KM。'],
    ['京东快递已收取件，以守护之名，奔赴每一份信任！如有疑问请随时拨打', '京东快递已收取件，以守护之名，奔赴每一份信任！'],
    ['您的快件已到达，电话：***********', '您的快件已到达'],
    ['您的快件已到达，电话：*********** 联系电话：***********。', '您的快件已到达。'],
    ['您的快件正在派送中，请您准备签收（快递员：示例，联系电话：***********，营业部电话：***********）。（我将尽全力为您解决！）您也可以随时拨打',
      '您的快件正在派送中，请您准备签收（快递员：示例）。（我将尽全力为您解决！）'],
    ['您的快件已送达，快递件：示例，联系电话：*********** ，发医药用京东', '您的快件已送达，快递件：示例，发医药用京东'],
    ['待再次派送，快递员电话：***********，营业部电话：***********如果您有任何建议', '待再次派送，如果您有任何建议'],
    // A forwarder's steps, translated word for word.
    ['Domestic allocation has begun', 'Domestic sorting has begun'],
    ['Under domestic allocation', 'Domestic sorting is in progress'],
    ['Domestic allocation has been completed.', 'Domestic sorting is complete.'],
    ['Start on-site transportation and shipment', 'Shipped from the origin site'],
    ['Prepared for last mile handover', 'Ready to be handed over to the local carrier'],
    ['Shipment delivered to iMile RDC or lastmile vendor', 'Transferred to iMile or the local carrier'],
    ['Move to the next lower-level branch office', 'On its way to the next branch office'],
    ['In transit, it is currently in transit to the next facility', 'In transit to the next facility'],
    ['Flight has flown', 'The flight has departed'],
    ['Shipment of flight departure', 'Flight departure'],
    ['leave the city', 'Left the city'],
    ['Customs clearanceisin progress', 'Customs clearance is in progress'],
    ["Item on it's way to the sample locker", 'Item on its way to the sample locker'],
    ['Shipment in transit at 【EX,Sample】, please wait in patience.', 'Shipment in transit at EX, Sample, please wait patiently.'],
    // North Macedonia's post in its seven-bit letters.
    ['Pratkata se prima od Ispra}a~', 'Pratkata se prima od Ispraḱač'],
    ['Pristignata vo Naizmeni!na po{ta (Izlez)', 'Pristignata vo Naizmenična pošta (Izlez)'],
    ['Pratkata e stavena vo vre}a(Izlez)', 'Pratkata e stavena vo vreḱa(Izlez)'],
    ['Za isporaka na {alter', 'Za isporaka na šalter'],
    ['Ispora~ana', 'Isporačana'],
    // The address a recipient corrected is theirs.
    ['Client Correct the Information：{City: Example Town}>>{City: Sample Town}', 'Client Correct the Information'],
    ['The package rerouting was canceled due to . The shipment will be delivered to the home address.', 'The package rerouting was canceled. The shipment will be delivered to the home address.'],
    ['Die Paketumleitung wurde aufgrund storniert. Die Sendung wird an die Hausadresse zugestellt.', 'Die Paketumleitung wurde storniert. Die Sendung wird an die Hausadresse zugestellt.'],
    ['The parcel will be returned to the Example warehouse. Delivery failed due to', 'The parcel will be returned to the Example warehouse. Delivery failed'],
    ['The package is on 【a flight from to , with a stopover at ANC01R 】and has already taken off.', 'The package is on a flight with a stopover at ANC and has already taken off.'],
    ['The package is on 【a flight from to , with a stopover at BAKR 】and has already taken off.', 'The package is on a flight with a stopover at BAK and has already taken off.'],
    ['Loaded at 【示例】，departed for 【示例转运中心】。', 'Loaded at 示例, departed for 示例转运中心。'],
    ['Tu envío ha salido de【ABC-Ejemplo.Cedis】con destino a【ABC-Muestra.pdv】', 'Tu envío ha salido de ABC-Ejemplo.Cedis con destino a ABC-Muestra.pdv'],
    ['Customs clearance succeded', 'Customs clearance succeeded'],
  ])('reads %j', (text, expected) => {
    expect(plainWords(text)).toBe(expected);
    expect(plainWords(expected)).toBe(expected);
  });

  it.each([
    'Export cleared & released.', 'Arrived at EU border, queuing for entry; estimated entry on: 2026-12-01 12:00:00', 'Vessel departed. 2026-12-01 12:00:00',
    'En reparto, tu envío llega hoy', '邮件到达处理中心【GB Example Town】', '邮件到达处理中心【深圳市】', 'Handed back to DS Example', 'Redelivery item has been booked', 'Unsuccessful delivery attempt', 'Unsuccessful pickup attempt', 'In transit. In transit to the hub', 'Example Town, Example Town', 'Delivered [at 10:00, local time]', 'Entregado,00000', 'SAMPLEVILLE,Item arrived', 'On its way between EXAMPLE and SAMPLE', 'Pick up is scheduled on 2026-12-01 09:50:55',
    '<wrong address>', '<Route Diversion>', '<User refused>', '<A wrong address>', '【<BOG>】 AirPlane clearance finish', 'ETA【<BR>】<<2026-12-01 17:55:54>',
    '<DEL> <TR> <B>', 'Weight < 5 kg > 2 kg', 'Handed to J&T, H&M  and B&Q;', 'AT&T; &lt without its end', 'Scan&unknown;', '&#0; &#133; &#xD800; &#9999999;',
    'Example Shop\n1 Example Street\n00000 Example Town', 'You can check the delivery status here:', 'Held (tracking: https://post.example/?a=1&b=2)',
    'Please find more information here.', 'Discount of 20% on 5% of parcels', '(中文:派送中)', 'Delivered by Mailbox, PIN: Yes, Door NO: 12.', 'Delivered, Receiver Type:【Neighbour】.',
    '¡Envío entregado! La persona que recibió el envío【Sample Recipient】.', 'Flight ETD Dec 10.', 'Did you order in Dec? 10 parcels are left',
    'For Delivery Issues & Tracking Support, Contact GOFO', 'Delivered, Door/Yard. For Delivery Issues & Tracking Support, Contact GOFO at +1 000 000-0000. Held at the station.',
    FAREWELL, 'Sold by Example.Com Services', 'Delivered by Example Office', 'Due to be delivered today by Example DO', 'Example(N0.6) Distribution Center', 'Options: 1) a neighbour, 2) the shop',
    '您的快件已离开【示例站】，正在发往下一站的路上', '您的快件已送达至【示例站】', '正在长途运输中，当前位于【示例市】，距离下一站【示例转运场】123KM。',
    '您的快件已到达【示例站】，电话：13800000000', '如有疑问请随时拨打', '包裹已在发往下一站的路上',
    'Not picked up due to other reason', 'Held due to customs. Wait for the notice', 'Parcel received by local facility.', 'Undelivered by', 'Delivered to', 'Processing...', 'Processing ...', 'Processing…', 'Example Shop Inc.', 'Submitted to Example..', 'v. 2.',
    '计划当地12/10送仓~', '[{facilityCode=XX-0}] Arrived at local delivery center',
  ])('leaves %j as it is', (text) => {
    expect(plainWords(text)).toBe(text);
  });

  it('keeps the full stop within the name of a place', () => {
    expect(plainWords('Handed over to 【Example.Sample Post】')).toBe('Handed over to Example.Sample Post');
  });

  it("keeps a pickup point's lines", () => {
    expect(plainWords('Bits &amp; Bobs\n1  Example Street')).toBe('Bits & Bobs\n1 Example Street');
  });
});

describe('the words of a scan beside its stage and its place', () => {
  it.each([
    ['in_transit', '清关完成/Customs clearance completed', 'Customs clearance completed'],
    ['in_transit', '航班已起飞（The flight has taken off）', 'The flight has taken off'],
    ['in_transit', '目的国清关完成 (Customs clearance in the destination country has been completed )', 'Customs clearance in the destination country has been completed'],
    ['in_transit', '预计配载01-02航班（Estimated flight departure time (ETD:January 2)', 'Estimated flight departure time (ETD:January 2)'],
    // A forecast has the stage of the scan before it, whatever that is.
    ['accepted', '预计配载01-02航班（Estimated flight departure time (ETD:January 2)', 'Estimated flight departure time (ETD:January 2)'],
    ['in_transit', 'Flight dispatched（航班已飞）', 'Flight dispatched'],
    ['customs', '清关中（Customs clearance is underway）', 'Customs clearance is underway'],
    ['in_transit', '货物已交UPS/USPS,The goods have been delivered to UPS/USPS', 'The goods have been delivered to UPS/USPS'],
    ['in_transit', 'Votre colis est en transit dans notre réseau local.,运输途中', 'Votre colis est en transit dans notre réseau local.'],
    // Its English says something else than the Chinese, 目的港已提货.
    ['in_transit', '目的港已提货 Delivery has been made at the destination port', 'The goods have been collected at the destination port'],
  ])('are, of a row in two languages for %s, "%s", the English alone', (stage, written, shown) => {
    expect(scanWords(written, stage)).toBe(shown);
    expect(plainWords(written)).not.toBe(shown);
  });

  it.each([
    // The English alone would not say the stage the scan has.
    ['delivered', '航班已起飞（The flight has taken off）'],
    [null, '清关中（Customs clearance is underway）'],
    // A courier, a signer, a number, a site and a ship are not the row again.
    ['out_for_delivery', 'Out for delivery (示例)'],
    ['delivered', 'Signed by the recipient(示例)'],
    ['registered', '已下单 Last mile tracking number:EXAMPLE'],
    ['in_transit', '已装柜(船名航次：EXAMPLE SHIP 014E)'],
    ['in_transit', '货件信息已发送给 FedEx'],
    ['in_transit', 'Arrived at 【示例中心】'],
  ])('stay whole for %s: "%s"', (stage, written) => {
    expect(scanWords(written, stage)).toBe(plainWords(written));
  });

  it('do not give the place a second time in brackets', () => {
    expect(scanWords('Departed Pickup Point [Example Town]', 'in_transit', 'Example Town')).toBe('Departed Pickup Point');
    expect(scanWords('Departure from [Example Town]', 'in_transit', 'EXAMPLE TOWN')).toBe('Departure from Example Town');
    expect(scanWords('Saída enviada para [Exemplo]', 'in_transit', 'Exemplo')).toBe('Saída enviada para Exemplo');
    expect(scanWords('Departed Pickup Point [Example Town]', 'in_transit', 'Sample City')).toBe('Departed Pickup Point [Example Town]');
    expect(scanWords('Delivered (Example Town)', 'delivered', 'Example Town')).toBe('Delivered (Example Town)');
    expect(scanWords('Shipment details: [Example Town]', 'in_transit', 'Example Town')).toBe('Shipment details: [Example Town]');
  });

  it('do not give the place again after dashes', () => {
    expect(scanWords('NOA received----EXAMPLE CITY, EXAMPLE CITY, GB', 'in_transit', 'EXAMPLE CITY, GB')).toBe('NOA received');
    expect(scanWords('The parcel has been delivered.----Example Town', 'delivered', 'Example Town')).toBe('The parcel has been delivered.');
    expect(scanWords('NOA received----EXAMPLE CITY, GB', 'in_transit')).toBe('NOA received----EXAMPLE CITY, GB');
    expect(scanWords('Held ---- see the note: Example', 'in_transit', 'Example Town')).toBe('Held ---- see the note: Example');
  });

  it('are what an answer gives, and a stored row in the older words is the same scan', () => {
    const rows = [['清关完成/Customs clearance completed', 'Customs clearance completed', 'wochi-international'], ['Arrival at Transit Hub [Example Town]', 'Arrival at Transit Hub', 'hywl'],
      ['Receive item at office of exchange (Inb)', 'Receive item at office of exchange (inbound)', 'unknown'], ['Delivery details updated.Recipient information updated', 'Delivery details updated. Recipient information updated', 'unknown']];
    for (const [written, shown, source] of rows) {
      const scan = { time: '2026-12-01T10:00:00Z', stage: 'in_transit', description: written!, location: 'Example Town' };
      expect(normalizeCarrierResult({ status: 'in_transit', events: [scan] }).events![0]!.description).toBe(shown);
      const policy = sameInstantIdentityPolicy(source!, { supportsScanMatching: true });
      const incoming = { stage: 'in_transit', description: shown!, location: 'Example Town', providerCode: '' };
      expect(policy?.matches?.(incoming, { ...incoming, description: written! }), written).toBe(true);
      expect(policy?.matches?.(incoming, { ...incoming, description: 'Held at the station' }), written).toBe(false);
    }
  });
});

describe('an answer whose words hold HTML', () => {
  const answer = {
    status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Held &amp; <b>checked</b>', sender_name: 'L&#39;Exemple',
    pickup_point: 'Bits &amp; Bobs\n1 Example Street', tracking_url: 'https://post.example/?a=1&amp;b=2',
    events: [
      { time: '2026-12-02T10:00:00Z', description: 'Held &amp; <b>checked</b>', original_description: 'Tenu &amp; <b>v&eacute;rifi&eacute;</b>', location: 'Logro&ntilde;o' },
      { time: '2026-12-01T10:00:00Z', description: '<wrong address>', location: 'Example & Co' },
    ],
  };

  it('is given as plain text, whichever carrier wrote it', () => {
    expect(normalizeCarrierResult(answer)).toMatchObject({
      last_status_text: 'Held & checked', sender_name: "L'Exemple", pickup_point: 'Bits & Bobs\n1 Example Street', tracking_url: answer.tracking_url,
      events: [{ description: 'Held & checked', original_description: 'Tenu & vérifié', location: 'Logroño' }, { description: '<wrong address>', location: 'Example & Co' }],
    });
    expect(answer.events[0]!.description).toBe('Held &amp; <b>checked</b>');
  });

  it("drops an address in a mail link, and reads a copied USPS scan's arrow", async () => {
    const [event] = normalizeCarrierResult({ status: 'in_transit', events: [{ time: '2026-12-01T10:00:00Z',
      description: 'Delivery failed. Contact us at <a href="mailto:help@post.example">help@post.example</a>' }] }).events!;
    expect(event!.description).toBe('Delivery failed. Contact us');
    const tracker = new UniversalTracker({ browserLookup: async () => ({ status: 'in_transit', last_status_text: null, last_update: null, expected_delivery: null,
      events: [{ time: '2026-12-01T10:00:00Z', description: 'Departed USPS Facility -&gt; Your item departed our USPS facility in EXAMPLE CITY, NY 10001 on December 1, 2026 at 10:00 am.' }] }) });
    const result = await tracker.fetchSource('Ship24', 'LX473100296US');
    expect(result).toMatchObject({ events: [{ description: 'Departed USPS Facility' }] });
  });

  it.each(['four-px', 'dhl-ecommerce-es', 'nz-post'])('lets a %s scan take over its row stored with the HTML or the link', (source) => {
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    const incoming = { stage: 'in_transit', description: ARRIVED, location: '', providerCode: '' };
    expect(policy?.matches?.(incoming, { ...incoming,
      description: `${ARRIVED} (homepage / online shipment tracking: <a href='https://post.example/?id=1'><span class='arrow'>https://post.example/?id=1</span></a>)` })).toBe(true);
    expect(policy?.matches?.(incoming, { ...incoming, description: 'Held &amp; checked' })).toBe(false);
  });

  it.each([
    ['wanbexpress', 'delivered', 'Entregado,Ya hemos entregado tu envío.', 'Entregado. Ya hemos entregado tu envío.'],
    ['cne', 'out_for_delivery', 'En reparto,Tu envío está en reparto, se entregará en el día de hoy.', 'En reparto. Tu envío está en reparto, se entregará en el día de hoy.'],
    ['bfe-express', 'in_transit', 'Tu paquete fue recibido por en: SAMPLE CENTRE', 'Tu paquete fue recibido en: SAMPLE CENTRE'],
    ['17feia', 'in_transit', 'Export cleared & released. 2026-12-01 14:34:00', 'Export cleared & released.'],
    ['dtdc', 'in_transit', 'On its way between SAMPLE and SAMPLE', 'On its way within SAMPLE'],
    ['yunexpress', 'ready_for_pickup', 'DELIVERED_TO_LOCKER', 'Delivered to the parcel locker'],
    ['yunexpress', 'delivered', 'Delivered,handed_to_customer', 'Delivered, handed to customer'],
    ['yanwen', 'in_transit', 'preparing_customer_collection', 'Preparing your parcel for collection'],
    ['unknown', 'in_transit', 'HEAD_SIGN', 'Received at the warehouse'],
    ['unknown', 'in_transit', '邮件到达处理中心【GB Arriyal at Processin】', '邮件到达处理中心【GB】'],
    ['js-express', 'failed_attempt', '【Sample 01】 Back To DS.', '【Sample 01】 Back at the delivery station.'],
    ['ekart', 'exception', 'Marked RTO: ORDER_REJECT', 'Return to the seller: order refused'],
    ['unknown', 'in_transit', 'In transit. In transit', 'In transit'],
    ['correo-argentino', 'customs', 'EN PROCESO DE IMPORTACIÓN (*)', 'EN PROCESO DE IMPORTACIÓN'],
    ['yanwen', 'customs', 'begin cleance', 'Customs clearance started'],
    ['four-px', 'in_transit', 'Redel item has been sent for redelivery', 'Item has been sent for redelivery'],
  ])('lets a %s scan take over its row stored as "%s, %s"', (source, stage, written, shown) => {
    const policy = sameInstantIdentityPolicy(source, { supportsScanMatching: true });
    for (const location of ['', 'Example Town']) {
      const incoming = { stage, description: shown, location, providerCode: '' };
      expect(plainWords(written)).toBe(shown);
      expect(policy?.matches?.(incoming, { ...incoming, description: written }), location).toBe(true);
      expect(policy?.matches?.(incoming, { ...incoming, description: `${written} again` }), location).toBe(false);
    }
  });
});
