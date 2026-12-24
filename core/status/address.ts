import { foldedWording } from './action.js';

/**
 * The wordings with which a carrier says it could not deliver because the address is wrong or incomplete, and still
 * holds the parcel: it waits for a right one. Whole wordings, as in action.ts. `normalizeCarrierResult` reads them into
 * `address_problem`, which is no `recipient_action`: who may give the right address, the recipient or the sender alone,
 * differs by carrier, and the wording doesn't say it.
 *
 * Left out: a carrier that corrects the address itself ("We are attempting to update the address"), one that checks it
 * or announces more news, a parcel already on its way back for it, and an addressee nobody knows there, which is no
 * address to correct.
 */
const WRONG = '(?:wrong|incorrect|insufficient|bad)';

/** Each wording lowercased, without accents and final full stop. */
const WORDINGS: readonly RegExp[] = [
  // The bare reason, as iMile (its codes "WA-…"), J&T, USPS, FAN Courier, SkyPostal and the lines that relay them write it.
  new RegExp(`^<?${WRONG} address\\.?>?(?:\\(insufficient address details\\))?$`),
  /^wa-incorrect (?:house number|street name|postal code)$/,
  /^(?:incidence\. )?(?:incorrect \/ incomplete|incomplete \/ incorrect) address(?: \(no se localiza direccion del destinatario\))?$/,
  /^the driver failed to deliver due to wrong address, we will contact you and confirm the address$/,
  // Ecoscooting and the other last miles of Cainiao, AliExpress and 4PX.
  /^(?:delivery attempt failure, )?your shipment (?:delivery attempt failed|has encountered an exception at last mile station) \[recipient address unknown\/incorrect\](?: direccion de entrega incorrecta)?$/,
  /^delivery failed: recipient address unknown\/incorrect$/,
  /^(?:delivery attempt failure, |attempted delivery: )address is unknown ?\/ ?wrong$/,
  /^(?:delivery attempt unsuccessful\. ?)+delivery address is incorrect$/,
  /^(?:delivery failed-address issue|delivery attempt \(incorrect address\)|not delivered-bad address)$/,
  // YWE's network in the United States: "the warehouse" is its own.
  /^parcel delivery (?:failed|abnormal) \[(?:wrong address|missing apartment\/unit\/suite number)\]\. ?parcel will be returned to the warehouse$/,
  // SpeedX.
  /^parcel received but with incorrect address\. note: please contact with customer service directly and schedule delivery$/,
  /^attempted delivery: invalid address\. (?:missing apartment# \/ suite#|usps address|not a valid destination)\. the package is undeliverable and (?:schedule to redelivery|return to facility)$/,
  // GOFO, in English and Italian.
  /^(?:delivery exception, )?incorrect\/insufficient address(?:, additional details required for delivery)?(?:\. for delivery issues\b.*)?$/,
  /^(?:your package has been back to the sorting center|delivery failed), type: incorrect address(?: or recipient has moved)?\. please check (?:the email (?:from|sent by) gofo|gofo emails)\b.*$/,
  /^(?:consegna fallita|il suo pacco e stato riportato al centro di smistamento), tipo: indirizzo errato$/,
  // J&T Express in Australia, the United Kingdom, Mexico and Germany.
  /^we couldn't deliver - the address details appear to be incorrect\. please update your delivery address$/,
  /^the delivery address is incomplete or incorrect$/,
  /^【[^】]*】\s?(?:\[[^\]]*\]\s?)?\[(?:address not found|informacion de direccion incompleta o incorrecta)\](?:, problemtype=.*)?$/,
  // JS Express, which passes on the last mile's request.
  /^the recipient's address is unclear or wrong and the delivery failed\. .*\bthe recipient should contact the local office$/,
  /^address incomplete\/incorrect, delivery failed\. .*\brecipient to contact local office\b.*$/,
  /^the address is insufficient\. (?:could you )?please ask the recipient to contact\b.*$/,
  /^the address is (?:insufficient and|incorrect and there is missing information\. it) is on its way back to the processing center\. please ask the recipient to contact\b.*$/,
  /^the delivery address is incorrect\. please ask the recipient to contact\b.*$/,
  /^invalid address, delivery failed, returned to warehouse\. please ask the recipient to contact\b.*$/,
  /^收件人地址不详或有误[，,]派送失败.*让收件人联系.*$/,
  // GLS and DPD.
  /^the parcel (?:is stored in the parcel center\. it cannot|could not) be delivered as further address information is needed$/,
  /^we couldn't deliver your parcel(?: and had to return it to the depot)?, the address is incorrect$/,
  /^parcel not delivered - wrong address$/,
  /^(?:leider konnten wir ihr paket nicht zustellen|unfortunately we have not been able to deliver your parcel)\. \(?consignee address not correct\)?$/,
  /^przesyłka niedoreczona - błedny adres$/,
  /^endereco do destinatario incompleto ou ilegivel(?: \([^)]*\))?$/,
  // DHL in Germany, and DHL eCommerce.
  /^due to an address error, the shipment could not be delivered(?: and will be held|\. please find more information here)?$/,
  /^aufgrund eines adressfehlers konnte die sendung nicht zugestellt werden(?:\. naheres zum sendungsstatus finden sie hier)?$/,
  /^incorrect address details: delivery not possible$/,
  // La Poste, which asks for what is missing; its "Nous procédons à sa correction" asks nothing. Chronopost.
  /^l'adresse de livraison est incomplete et nous ne pouvons pas vous livrer votre colis\. .*\bvous pouvez contacter notre service clients\b.*$/,
  /^echec de livraison, en attente d'instructions pour nouvelle livraison \(adresse erronee ou insuffisamment precise\)$/,
  /^adresse incorrecte$/,
  // Poste Italiane.
  /^(?:consegna non andata a buon fine perche l'indirizzo del destinatario risulta errato o incompleto\. contatta assistenza|indirizzo errato)$/,
  // Spain and Latin America: 360Lion, Sending, TIPSA, Shouwu's relays, MRW, SEUR, Correos Express, Forza Delivery, Andreani; Anjun in Brazil.
  /^incidencia de entrega\(se marca una incidencia\[direccion incorrecta\]\.\)$/,
  /^(?:incidencia en el reparto\. ?)?direccion incorrecta(?: - faltan datos)?$/,
  /^direccion entrega incompleta$/,
  /^el envio no se ha entregado porque la direccion de entrega (?:es incorrecta|esta incompleta(?: o erronea)?)$/,
  /^(?:en almacen|estacionado)\. su envio no ha podido ser entregado porque la direccion que tenemos es incompleta o incorrecta\b.*$/,
  /^incidencia validada - datos de direccion de entrega incorrectos$/,
  /^te visitamos y no logramos realizar la entrega\. motivo: direccion incorrecta\b.*$/,
  /^a entrega falhou: endereco de destinario errado(?:, endereco errado)?$/,
  // Posts and parcel lines elsewhere.
  /^couldn't deliver your parcel due to incorrect address$/,
  /^delivery exception (?:—|-) incorrect address(?: - apartment\/suite number)?$/,
  /^the item could not be delivered(?:, because the address is incorrect| due to an incorrect address)$/,
  /^shipment not delivered; incorrect address$/,
  /^unable to deliver, incomplete address$/,
  /^the shipment could not be delivered because the address was not found$/,
  /^attempted delivery - consignee address is incorrect$/,
  /^not delivered - address incomplete$/,
  /^delivery office: wrong delivery address$/,
  /^delivery failed, incorrect or incomplete address$/,
  /^delivery in progress-address issue \(please e-mail to make arrangement\)$/,
  /^undelivered and exceptions - invalid address or contact information$/,
  /^undelivered package - wrong address$/,
  /^unsuccessful delivery - address issue$/,
  /^shipment delayed, ?incorrect address$/,
];

/** Whether a scan's wording says that the address is wrong or incomplete and that the carrier still holds the parcel. */
export function isAddressProblem(text: string | null | undefined): boolean {
  if (!text) return false;
  const value = foldedWording(text);
  return WORDINGS.some((wording) => wording.test(value));
}
