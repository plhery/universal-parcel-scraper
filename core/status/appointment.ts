import { foldedWording } from './action.js';

/**
 * The wordings with which a carrier says that the parcel waits until its recipient books a day for the delivery, and
 * that no round follows without it. Whole wordings, as in action.ts. `normalizeCarrierResult` reads them into
 * `appointment_needed`, which is no `recipient_action`: that is a closed list of what customs asks.
 *
 * Left out: a missed delivery that merely offers another day while the next round comes by itself, a notice that the
 * recipient was told to book one, and an appointment the carrier makes with the recipient or with a shop itself.
 */

/** Each wording lowercased, without accents and final full stop. */
const WORDINGS: readonly RegExp[] = [
  // DPD in France, in the words of its page today and of its earlier trace pages.
  /^(?:nous n'avons pas pu livrer votre colis )?votre livraison est en attente d'une prise de rendez-vous : reprogrammez votre livraison maintenant$/,
  /^(?:nous n'avons pas pu livrer votre colis )?votre colis n'a pas pu etre livre, car (?:le destinataire etait absent|nous avons besoin d'un code porte ou d'un interphone) : reprogrammez votre livraison maintenant$/,
  /^livraison reportee, prise de rendez-vous necessaire$/,
  // GLS in Italy, which holds the parcel for a few working days.
  /^parcel not delivered as the consignee was absent, please book redelivery within \d{1,2} working days as per instructions provided by email or sms$/,
  /^destinatario assente al primo passaggio\. prego prenotare la consegna entro \d{1,2} giorni lavorativi, seguendo le istruzioni ricevute via mail o sms$/,
  /^not in delivery\. awaiting instructions by link included in received email or sms$/,
  /^spedizione non in consegna\. il destinatario puo'? prenotare la riconsegna tramite link presente in email ?\/ ?sms ricevuto$/,
  // Hermes in Germany after its last round, and its two-man delivery when nobody answered the telephone.
  /^recipient could not be met \d{1,2} times\. please book a delivery request within \d{1,2} days\. otherwise the shipping will be returned$/,
  /^empfanger\*in wurde \d{1,2} mal nicht angetroffen\. bitte buche innerhalb von \d{1,2} tagen einen zustellwunsch\. sonst erfolgt ein ruckversand$/,
  /^leider konnten wir dich telefonisch nicht erreichen\. bitte kontaktiere das depot, um den liefertermin zu bestatigen$/,
  // PostNord, for a heavy parcel.
  /^we have tried to deliver a \+?\d{1,3} kg shipment item to you\. please contact us to agree on a date for collection$/,
  // USPS, the day after its notice, once the post office holds the parcel.
  /^reminder to schedule redelivery(?: of your item)?(?: before .{1,40})?$/,
];

/** Whether a scan's wording says that the parcel waits until its recipient books a day for the delivery. */
export function isAppointmentNeeded(text: string | null | undefined): boolean {
  if (!text) return false;
  const value = foldedWording(text);
  return WORDINGS.some((wording) => wording.test(value));
}
