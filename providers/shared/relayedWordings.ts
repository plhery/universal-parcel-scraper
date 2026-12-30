import type { Stage } from '#catalog';

/**
 * Whole sentences universal providers relay for a parcel whose carrier's map does not stand behind them, read as the
 * carriers' own maps read them or as the scans around them settle. Matched without diacritics, whatever their capitals
 * and their closing full stop.
 */
const RELAYED: ReadonlyArray<readonly [stage: Stage, wording: RegExp]> = [
  // The order or its label, before anyone has the parcel. "Order pre-alerted" is Asendia Hong Kong's, "Parcel added" DHL
  // Parcel Netherlands', "Information about the item received" CTT's, "It's booked" Evri's return and "Shipment created
  // (…)" PostNet's; Deutsche Post adds the day the customer announced the item, and Envia names the company it books for.
  ['registered', /^(?:order pre-alerted|awaiting item from sender|parcel added|information about the item received|shipment info confirmed|it['’]s booked|the parcel label for the pickup has been produced|we will collect your package from the sender shortly|order created - we have been notified of your order|shipment created \(shipment created at [^()]{1,60}\)|dati spedizione trasmessi a liccardi|documentacion en linea por envia\b.{0,60}|online documentation by envia\b.{0,60})$/],
  ['registered', /^we['’]re expecting a parcel for you\. you['’]ll be notified when we have delivery information$/],
  ['registered', /^the posting of the item was announced to deutsche post by the customer on \d{1,2}\.\d{1,2}\.\d{4}$/],
  // Hermes before it has the parcel, as it says itself.
  ['registered', /^the shipment will be forwarded to hermes\. more information will follow as soon as we receive the shipment$/],
  // A courier on its way to the sender, before it has the parcel.
  ['registered', /^out for collection$/],
  // BUFFALO's row between the order and its shipping: the sender puts the order's details right.
  ['registered', /^client correct the information$/],
  // The order's label printed, a second after "Order Created".
  ['registered', /^order printed$/],
  // A Chinese line's order announced (预报), as Postal Ninja puts it into English; so are the five steps after it below.
  ['registered', /^order submission forecast$/],
  // Royal Mail's collection booked for an item, spelt as Royal Mail writes it.
  ['registered', /^collection request succ?ess?fully booked for item$/],
  // Joom Logistics' warehouse in China checking an order in, then receiving it, as Joom's own map reads both.
  ['accepted', /^order\(s\) \S{1,60} updated to status ['‘](?:checkin|received)['’]$/],
  // A courier's collection from the sender, whoever the courier, with the hotline JD's partner adds; Israel Post's and
  // Correo Uruguayo's and Correo Argentino's intake; China Post's receipt with its name cut; and a post's collection in UPU's French.
  ['accepted', /^揽收员\S{1,20}?已取件(?:[(（].*[)）])?$/u],
  ['accepted', /^国邮政已收取邮件$/u],
  // La Poste's drop-off at one of its points, in a provider's English.
  ['accepted', /^your package has been dropped off at a postal point$/],
  // The sender's drop-off at Chronopost, as its own map reads it, under a provider that names no carrier.
  ['accepted', /^colis depose par l['’]expediteur$/],
  ['accepted', /^(?:the item was received for shipping|ingreso a(?:l correo| correo uruguayo)|recevoir les envois du client \(otb\))$/],
  ['accepted', /^already placed in warehouse$/],
  // The line's pickup at the sender's warehouse, with the place Ship24 adds after four dashes.
  ['accepted', /^pick up at shipper['’]s warehouse(?:-{4}.{1,60})?$/],
  // Its notice of arrival at the destination, then the last mile's receipt of the parcel from the line, as YunExpress's own
  // map reads both, and the delivery it plans, days before the round, in the same form.
  ['in_transit', /^(?:noa received|order received from the sender|scheduled for delivery)(?:-{4}.{1,60})?$/],
  // The post's offices at work on an item, in UPU's French, in PTT's Turkish translated, and Israel Post's dispatch with the
  // bag's office before it.
  ['in_transit', /^(?:inserer envoi dans (?:le sac \(otb\)|un sac domestique)|recevoir envoi au bureau echange \(inb\)|outbound item des?patched|sent from the outward office of exchange|added to the bag|the bag was closed|the recipient opened the center bag|[a-z][a-z\d ]{1,29} - item shipped|bundling scan|bag received(?: for forwarding)?|item received at destination|acceptance at destination(?:, [a-z .'-]{1,40}, [a-z]{2})?)$/],
  ['in_transit', /^(?:the shipment was sent abroad \(outgoing\) the item was forwarded to the destination country \(outgoing\)|the bag was closed, and it left the ptt workplace and was sent to the ptt workplace|entered ptt workplace overseas reception shipment registration was completed)$/],
  // A line's freight: the air waybill it goes under, its notice of arrival, the cargo terminal's intake and the last mile's
  // collection there; and a last mile's hub.
  ['in_transit', /^(?:the item is tied to a mawb and ready for shipment|received noa|inbound|local courier pickup|hub scan)$/],
  // A Chinese line's parcel leaving its warehouse, past the port, and its flight, in Postal Ninja's English.
  ['in_transit', /^(?:out of the warehouse|passed through port|has taken off|has landed)$/],
  // POS Indonesia's step with the scan after it: the parcel leaving, reaching or handled at a hub or a branch.
  ['in_transit', /^on shipping \| paket (?:keluar dari|tiba di|diproses di) \S.{0,60}$/],
  // La Poste's way to its platform in a provider's English, New Zealand's release of an import, FAR International's hand-over
  // to the local post after it, CLA's wait for the flight, and JS Express's Austrian depots, which name themselves first.
  ['in_transit', /^(?:your package is being sent to the logistics platform|your item has been cleared for import into its destination country|delivery to local carrier|this shipment is waiting flight(?:-已出货[,，]等待航班起飞)?|at\d{2} your order has been received)$/u],
  // The line haul, the release at the border and the carrier that takes over: FedEx International Connect's hand-over in
  // the destination country and its hub, 17FEIA's truck in the EU, FedEx's release with the place after a dash, and a
  // sender's dispatch from the United States that Meest relays.
  ['in_transit', /^(?:airline handover in destination country|international hub|entered the eu|import released|shipped from [a-z][a-z .'-]{1,30}, usa|international shipment release - (?:import|export) [-–—] \S.{0,60})$/],
  // The delivering carrier's depots: Canadian last-mile rows ("Task assigned", between the hub and the sorting), BUFFALO's,
  // SFC's local courier, InPost's hub in the UK, Ciblex's check, Colis Privé's driver receiving the parcel before the round,
  // an Italian line's weighing and departure.
  ['in_transit', /^(?:(?:delivery )?task assigned|[a-z]{2,5}dc received|local courier warehouse, received and ready for processing|the courier has received this parcel|your parcel is at our national hub|we have your item and will process it for delivery|your shipment is at the distribution center\. we are preparing it for delivery|the package has been received at the branch|colis controle(?: - \S.{0,60})?|colis recu par le distributeur|pesato|spedizione partita|center[ _]check[ _]weight)$/],
  // J&T Express Germany's departure from its transit center in German, as its own map reads it, under a provider that
  // names no carrier.
  ['in_transit', /^die sendung wird vom umschlagzentrum an den nachsten bestimmungsort versandt$/],
  // YTO's overseas centres, which name themselves before the label, receiving a parcel.
  ['in_transit', /^[^,，【】]{1,60}[,，] ?已收入$/u],
  // JD's departure and its long haul, as `plainWords` leaves the sentences a provider cuts.
  ['in_transit', /^(?:您的(?:生鲜|医药冷链)?快件已离开|正在长途运输中，距离下一站\d+km)$/u],
  // Sameday's warehouses in Bulgarian, the local or the central one, and the way to them.
  ['in_transit', /^пратката е (?:в (?:местния|централния) склад и (?:ще бъде обработена|скоро ще бъде доставена) скоро|на път към (?:местния|централния) склад)$/u],
  // Customs abroad: the item at the place customs names, its import approved but still to be cleared at another office, and
  // Cainiao's supervised warehouse in Brazil, before the release.
  ['customs', /^(?:到达海关指定机构|境外海关批准进口[，,]但需转关清关|regulatory warehouse inbound)$/u],
  // DPD's courier in the Baltics and Finland scanning the parcel on the way out of the terminal, as YunExpress's map reads it.
  ['out_for_delivery', /^parcel was scanned by courier before going out of terminal for delivery to consignee$/],
  // GEODIS's round with the day it planned, and NZ Post's courier.
  ['out_for_delivery', /^(?:on delivery(?:\. scheduled delivery date: \S{1,12})?|your item is with our courier for delivery\. it should be with you today)$/],
  // YTO's overseas station sending it out, and DPD France's word to the recipient, minutes after the round starts, that the
  // parcel comes today, as those carriers' maps read both.
  ['out_for_delivery', /^[^,，【】]{1,60}[,，] ?派送扫描$/u],
  ['out_for_delivery', /^the consignee is informed by (?:e-?mail|sms) of the delivery of his parcel today$/],
  // The round: InPost's driver in the UK, the parcel entered into the courier's scanner, DPD Portugal's "Em distribuição",
  // Correo Argentino's postman and Sameday's courier in Bulgarian.
  ['out_for_delivery', /^(?:en poder del cartero|your parcel is with one of our drivers for delivery|entered into handheld device of the courier|in distribution|куриерът ще достави пратката скоро(?:\. .*)?)$/u],
  // A post's missed delivery in the UPU's words.
  ['failed_attempt', /^unsuccessful \(physical\) delivery$/],
  // DHL eCommerce Netherlands' status codes in words, as a provider relays them: nobody home, and the recipient's wish for
  // another delivery, as that carrier's map reads both codes.
  ['failed_attempt', /^(?:delivery not attempted|not home new delivery)$/],
  ['in_transit', /^intervention receiver requests delivery at (?:accesspoint|another time date|different address|neighbours|parcelshop|parcelstation|preferred neighbours|safeplace)$/],
  // Poczta Polska's second notice of an item that waits at its office, as its own map reads it.
  ['ready_for_pickup', /^second unsuccessful \(physical\) delivery$/],
  // A pickup point: SpeedX's parcel shop, and a French relay's countdown.
  ['ready_for_pickup', /^(?:waiting for collection from parcelshop|\d{1,2} days? left to pick up the parcel from the pudo)$/],
  // JD's delivery with the place cut, and Sameday's.
  ['delivered', /^(?:您的快件已送达至|пратката е доставена успешно)$/u],
  // DPD France's word to the recipient, and its reminders days later, that the parcel waits in the Pickup point, as its
  // own map reads them.
  ['ready_for_pickup', /^the consignee is (?:notified|reminded) by (?:e-?mail|sms) (?:of|about) the availability of his parcel in the pickup parcelshop$/],
  // A pickup point's wait over, as SkyPostal's own map reads it: the parcel starts back.
  ['exception', /^customer failed to pick up package$/],
  // Brazil's customs refusing the import, as Correios's own map reads it.
  ['exception', /^importacao nao autorizada$/],
  // Held at an Italian depot for the sender's instructions, Ciblex's wait for the rest of the address, and Veho's delivery
  // issue before its adapter worded it.
  ['exception', /^(?:in giacenza|complement adresse|packagehaddeliveryissue)$/],
  // La Poste putting an address right before the parcel goes on, as its own map reads it.
  ['exception', /^the address on your package is incomplete or incorrect\. we are correcting it to ensure proper delivery of your package$/],
];

/** The stage of a sentence providers relay, or undefined when this list doesn't know it. */
export function relayedWordingStage(description: string): Stage | undefined {
  const wording = description.normalize('NFD').replace(/\p{Diacritic}/gu, '').normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
    .replace(/[.!。]$/u, '');
  return RELAYED.find(([, pattern]) => pattern.test(wording))?.[0];
}
