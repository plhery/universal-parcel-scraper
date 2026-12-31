import { foldedWording } from './action.js';

/**
 * The wordings with which a carrier says that it has what it was waiting for: a right address, a day for the delivery
 * or another instruction, from the recipient or the sender. A consumer that keeps showing an `address_problem` or an
 * `appointment_needed` over the scans after it can drop it at such a scan. Whole wordings, as in action.ts, of the
 * carriers whose wordings appear in address.ts and appointment.ts.
 *
 * Left out: a carrier correcting the address on its own, which stays open until it has done so, and a change somebody
 * only asked for.
 */

/** Each wording lowercased, without accents and final full stop. */
const WORDINGS: readonly RegExp[] = [
  // DPD in France, alone or with what was chosen: a day, a Pickup point, its depot, a completed address. The row of the
  // day's failed round that asks for a booking comes in the afternoon, at times minutes after the booking itself.
  /^les instructions de livraison(?: transmises par l'expediteur)? ont bien ete prises en compte(?:\. .+)?$/,
  // DPD elsewhere.
  /^we received your (?:delivery )?instructions(?: .+)?$/,
  /^we received your request to reschedule your delivery$/,
  /^wir haben ihre lieferanweisungen erhalten und berucksichtigt$/,
  /^your delivery (?:has been|was) (?:re)?scheduled according to your instructions$/,
  /^your parcel will be delivered to .+ according to your instructions$/,
  /^(?:back at parcel delivery centre after an unsuccessful delivery attempt|unfortunately we have not been able to deliver your parcel|at parcel delivery centre)\. new delivery date agreed upon$/,
  /^later delivery date agreed$/,
  /^morada corrigida pelo expedidor$/,
  /^as requested, your parcel will now be (?:delivered|left)\b.*$/,
  /^the parcel will now be delivered on an alternative date as requested$/,
  // GLS, in each language its sites word it in (carriers/gls-ch/language.ts), and GLS Italy's booked day.
  /^the changed delivery option has been saved in the gls system and will be implemented as requested$/,
  /^die geanderte zustelloption wurde im gls system erfasst und wird wunschgemaß umgesetzt$/,
  /^l'instruction de livraison est transmise et traitee par gls$/,
  /^cambio di modalita di consegna registrato e in lavorazione$/,
  /^el cambio ha sido guardado en el sistema de gls$/,
  /^a opcao de alteracao de entrega foi salva no sistema gls e sera implementada conforme solicitado$/,
  /^consegna prenotata il \S+$/,
  /^(?:consegna concordata con il destinatario|delivery date agreed with recipient)$/,
  // Hermes in Germany, and its two-man delivery.
  /^fur die sendung wurde ein wunsch(?:nachbar|paketshop) gebucht$/,
  /^ein wunschtag fur die zustellung wurde gebucht$/,
  /^fur die lieferung wurde die zustellung an eine wunschadresse gebucht\b.*$/,
  /^du hast den liefertermin bestatigt$/,
  /^der liefertermin deines auftrags wurde dir per \S+ mitgeteilt$/,
  /^du hast einen neuen liefertermin am .+ beauftragt$/,
  // Chronopost, La Poste, ACS, and the postal event as relays word it.
  /^instruction de livraison recue$/,
  /^votre colissimo sera livre a la date convenue entre le destinataire et le site de livraison$/,
  /^(?:new )?delivery instructions? received$/,
  /^delivery instructions (?:are|have been) provided by the (?:recipient|receiver)$/,
  // GOFO, SpeedX, PDN Express, Cainiao's last miles and the lines that relay them.
  /^(?:delivery )?address(?: is)? (?:updated|corrected)(?: - recipient has provided feedback and confirmed)?$/,
  /^address details corrected$/,
  /^delivery instruction added or address updated$/,
  /^consignee's address updated by customer service$/,
  /^your shipment address has been updated successfully ?, we will? arrange delivery according to new address$/,
  /^(?:change of delivery address|new delivery address stated)$/,
  // Spain, Portugal and Chile: Sending, Blue Express, SEUR, Correos Express, CTT Express.
  /^direccion corregida por el destinatario$/,
  /^direccion de destino actualizada$/,
  /^los datos del envio han sido modificados(?:: cambio de (?:domicilio|direccion)| y se entregara en un punto seur pickup)$/,
  /^mudanca de destino\. a incidencia ja foi gerida\b.*$/,
  /^(?:change address and delivery date|cambio direccion y fecha de entrega)$/,
  // MailAmericas has the form on which the buyer gives the right details.
  /^buyer info: (?:form received|formulario recibido)$/,
];

/** Whether a scan's wording says that the carrier has the address, the day or the instruction it was waiting for. */
export function isRequestAnswered(text: string | null | undefined): boolean {
  if (!text) return false;
  const value = foldedWording(text);
  return WORDINGS.some((wording) => wording.test(value));
}
